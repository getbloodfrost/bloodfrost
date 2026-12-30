#!/usr/bin/env python3
"""Bloodfrost CLI. Read prompts and JSON bodies from standard input."""

from __future__ import annotations

import argparse
import getpass
import http.client
import json
import os
from pathlib import Path
import re
import ssl
import sys
import tempfile
from urllib.parse import urlencode, urlsplit
import warnings


class Error(Exception):
    """Diagnostics that are safe to display."""


class Parser(argparse.ArgumentParser):
    def error(self, message):
        # Do not echo unexpected arguments, which could contain credentials.
        self.print_usage(sys.stderr)
        self.exit(2, "Invalid arguments. See --help for this command.\n")


def arguments():
    parser = Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--context", help="select a saved origin for this invocation")
    commands = parser.add_subparsers(dest="command", required=True)

    def actions(name):
        return commands.add_parser(name).add_subparsers(dest="action", required=True)

    def queries(p):
        p.add_argument("-q", "--query", action="append", metavar="FIELD=VALUE",
                       help="repeat for additional non-secret filters")

    ctx = actions("context")
    ctx.add_parser("list")
    for action in ("add", "use", "remove"):
        p = ctx.add_parser(action)
        p.add_argument("name")
        if action == "add":
            p.add_argument("url", help="HTTPS origin or loopback HTTP origin")

    actions("models").add_parser("list")
    commands.add_parser("quota", help="read usage and limits for the current virtual key")
    for name in ("chat", "infer"):
        p = commands.add_parser(name, help="read a prompt" if name == "chat" else "read a JSON object")
        p.add_argument("model" if name == "chat" else "path")
        p.add_argument("--stream", action="store_true", help="request a streaming response")

    for name in ("teams", "customers", "keys"):
        sub = actions(name)
        sub.add_parser("list")
        sub.add_parser("create", help="read a JSON object")
        operations = ("update", "rotate", "revoke") if name == "keys" else ("update", "delete")
        for op in operations:
            sub.add_parser(op).add_argument("id", type=int)
    logs = commands.add_parser("logs")
    logs.add_argument("id", nargs="?", type=int)
    queries(logs)
    queries(commands.add_parser("analytics"))
    providers = commands.add_parser("providers").add_subparsers(dest="action")
    providers.add_parser("list")
    providers.add_parser("health")
    providers.add_parser("models", help="discover models on a configured upstream").add_argument("upstream")
    prompts = actions("prompts")
    prompts.add_parser("list")
    prompts.add_parser("create", help="read a team ID, name and prompt content as JSON")
    for action in ("get", "delete", "append", "deploy", "stop", "run"):
        op = prompts.add_parser(action)
        op.add_argument("id", type=int)
        if action == "deploy":
            op.add_argument("version", type=int, help="saved version to serve")
        if action in ("deploy", "stop"):
            op.add_argument("--revision", type=int, required=True, help="current deployment_revision")
        if action == "run":
            op.add_argument("--stream", action="store_true", help="request a streaming response")
    api = actions("api")
    api.add_parser("list")
    api.add_parser("describe").add_argument("path")
    p = api.add_parser("request", help="call a same-origin /api/ path using a dashboard session")
    p.add_argument("method", type=str.upper, choices=("GET", "POST", "PUT", "PATCH", "DELETE"))
    p.add_argument("path")
    queries(p)
    return parser.parse_args()


def origin(value):
    """Accept an origin only, with no userinfo, base path, query or fragment."""
    if not isinstance(value, str) or not re.fullmatch(
            r"https?://(?:[a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])(?::[0-9]{1,5})?/?", value):
        raise Error("Expected an HTTPS origin or loopback HTTP origin.")
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        raise Error("Invalid origin.") from None
    if not parts.hostname or port == 0:
        raise Error("Invalid host or port.")
    if parts.scheme == "http" and parts.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise Error("HTTP is restricted to loopback. Use HTTPS for remote gateways.")
    return value.rstrip("/").lower()


def contexts(args):
    directory = Path(os.getenv("XDG_CONFIG_HOME") or Path.home() / ".config") / "bloodfrost"
    path = directory / "contexts.json"
    try:
        cfg = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        cfg = {"contexts": {}, "current": None}
    if not isinstance(cfg, dict) or set(cfg) != {"current", "contexts"} or not isinstance(cfg["contexts"], dict):
        raise Error("Invalid context configuration.")
    saved = cfg["contexts"]
    current = cfg["current"]
    name_pattern = r"[A-Za-z0-9][A-Za-z0-9_.-]{0,62}"
    for name in saved:
        if not re.fullmatch(name_pattern, name):
            raise Error("Invalid saved context name.")
        saved[name] = origin(saved[name])
    if current is not None and (not isinstance(current, str) or current not in saved):
        raise Error("Invalid active context.")
    if args.command != "context":
        selected = args.context if args.context is not None else current
        pin = os.getenv("BLOODFROST_URL")
        if selected is None and not pin:
            raise Error("Select a context or set BLOODFROST_URL.")
        if selected is not None and selected not in saved:
            raise Error("Unknown context.")
        url = saved[selected] if selected is not None else origin(pin)
        if pin and origin(pin) != url:
            raise Error("BLOODFROST_URL does not match the selected origin.")
        return url
    if args.action == "list":
        return cfg
    if not re.fullmatch(name_pattern, args.name):
        raise Error("Use a short alphanumeric context name with optional dots, dashes or underscores.")
    if args.action == "add":
        if args.name in saved:
            raise Error("Context already exists. Remove it before changing its origin.")
        saved[args.name] = origin(args.url)
        if current is None:
            cfg["current"] = args.name
    elif args.name not in saved:
        raise Error("Unknown context.")
    elif args.action == "use":
        cfg["current"] = args.name
    else:
        del saved[args.name]
        if current == args.name:
            cfg["current"] = None
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=directory, mode="w", encoding="utf-8", delete=False) as tmp:
        try:
            json.dump(cfg, tmp, indent=2)
            tmp.close()
            os.replace(tmp.name, path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)
    return cfg


def body():
    data = json.load(sys.stdin)
    if not isinstance(data, dict):
        raise Error("Expected a JSON object on standard input.")
    return data


def path_for(path, prefix):
    if not path.startswith(prefix) or not re.fullmatch(r"/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)+", path):
        raise Error(f"Expected a relative {prefix} path. Use -q for filters.")
    return path


def query(items):
    fields = []
    for item in items or []:
        field, sep, value = item.partition("=")
        if not sep or not re.fullmatch(r"[a-z][a-z0-9_]*", field) or re.search(
                r"password|secret|api_key|authorization|^key$|^token$|access_token", field):
            raise Error("Use non-secret filters in field=value form.")
        fields.append((field, value))
    return "?" + urlencode(fields) if fields else ""


def request(url, method, path, token=None, data=None, *, output=False):
    """One direct connection. No redirects, cookies, proxy discovery or credential reuse."""
    parts = urlsplit(url)
    if parts.scheme == "https":
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        tls.load_default_certs()
        conn = http.client.HTTPSConnection(parts.hostname, parts.port, context=tls, timeout=120)
    else:
        conn = http.client.HTTPConnection(parts.hostname, parts.port, timeout=120)
    headers = {"Accept": "application/json, text/event-stream", "Connection": "close"}
    if token:
        if not isinstance(token, str) or not re.fullmatch(r"[!-~]+", token):
            raise Error("Invalid bearer credential.")
        headers["Authorization"] = "Bearer " + token
    payload = None
    if data is not None:
        payload = json.dumps(data, allow_nan=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    try:
        conn.request(method, path, payload, headers)
        with conn.getresponse() as response:
            if not 200 <= response.status < 300:
                raise Error(f"Gateway returned HTTP {response.status}.")
            if output:
                while chunk := response.read1(65536):
                    sys.stdout.buffer.write(chunk)
                    sys.stdout.buffer.flush()
                if response.length:
                    raise Error("Incomplete response body.")
                return None
            raw = response.read()
            return json.loads(raw) if raw else {}
    finally:
        conn.close()


def credential(name):
    value = os.getenv(name)
    if value and not os.getenv("BLOODFROST_URL"):
        raise Error("Set BLOODFROST_URL to pin environment credentials to the selected origin.")
    return value


def proxy(args, url):
    key = credential("BLOODFROST_VIRTUAL_KEY")
    if args.command == "quota":
        if not key:
            raise Error("Set BLOODFROST_VIRTUAL_KEY to read quota.")
        return request(url, "GET", "/api/governance/virtual-keys/quota", key)
    if args.command == "models":
        return request(url, "GET", "/v1/models", key)
    if args.command == "prompts":
        if args.id <= 0 or not key:
            raise Error("Supply a positive prompt ID and set BLOODFROST_VIRTUAL_KEY.")
        path = f"/v1/prompts/{args.id}/chat/completions"
        payload = body()
    elif args.command == "chat":
        path = "/v1/chat/completions"
        payload = {"model": args.model, "messages": [{"role": "user", "content": sys.stdin.read()}]}
    else:
        path = path_for(args.path, "/v1/")
        payload = body()
    if args.stream:
        payload["stream"] = True
    return request(url, "POST", path, key, payload, output=True)


def management_route(args):
    action = getattr(args, "action", None)
    if getattr(args, "id", None) is not None and args.id <= 0:
        raise Error("Expected a positive ID.")
    if args.command in ("teams", "keys", "customers"):
        path = "/api/virtual-keys" if args.command == "keys" else "/api/teams"
        if action == "list":
            return "GET", path, None
        if action in ("create", "update"):
            payload = body()
            if args.command == "customers" and payload.get("parent_team_id", 0) != 0:
                raise Error("Customers are top-level teams. Use teams for child teams.")
            return ("POST", path, payload) if action == "create" else ("PATCH", f"{path}/{args.id}", payload)
        if action == "rotate":
            return "POST", f"{path}/{args.id}/rotate", {}
        return "DELETE", f"{path}/{args.id}", None
    if args.command == "prompts":
        path = "/api/prompt-repo/prompts"
        if action == "list":
            return "GET", path, None
        if action == "create":
            return "POST", path, body()
        path += f"/{args.id}"
        if action == "append":
            return "POST", path + "/versions", body()
        if action in ("deploy", "stop"):
            if args.revision < 0 or (action == "deploy" and args.version <= 0):
                raise Error("Supply a nonnegative deployment revision and a positive version to deploy.")
            return "PUT", path + "/deployment", {"version": args.version if action == "deploy" else 0,
                                                 "base_revision": args.revision}
        return ("DELETE" if action == "delete" else "GET"), path, None
    if args.command == "providers":
        if action == "models":
            return "POST", "/api/providers/models", {"upstream": args.upstream}
        if action == "health":
            return "POST", "/api/providers/health", {}
        return "GET", "/api/providers", None
    filters = query(args.query)
    if args.command == "api":
        path = path_for(args.path, "/api/")
        if path.startswith("/api/auth/") and path not in ("/api/auth/me", "/api/auth/status"):
            raise Error("Session management is handled by the CLI.")
        data = body() if args.method in ("POST", "PATCH", "PUT") else None
        return args.method, path + filters, data
    path = f"/api/governance/{args.command}"
    if args.command == "logs" and args.id:
        path += f"/{args.id}"
    return "GET", path + filters, None


def dashboard(args, url):
    method, path, data = management_route(args)
    email = os.getenv("BLOODFROST_EMAIL")
    if not email:
        raise Error("Set BLOODFROST_EMAIL for dashboard commands.")
    password = credential("BLOODFROST_PASSWORD")
    if not password:
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            password = getpass.getpass(f"Password for {url}: ")
    login = request(url, "POST", "/api/auth/login", data={"email": email, "password": password})
    if not isinstance(login, dict) or not login.get("token"):
        raise Error("No dashboard session returned.")
    token = login["token"]
    try:
        if args.command == "customers" and args.action in ("update", "delete"):
            teams = request(url, "GET", "/api/teams", token)["teams"]
            if not any(t["id"] == args.id and t.get("parent_team_id", 0) == 0 for t in teams):
                raise Error("Unknown customer.")
        result = request(url, method, path, token, data, output=args.command == "api")
        if args.command == "customers" and args.action == "list":
            result["teams"] = [t for t in result["teams"] if not t.get("parent_team_id")]
        return result
    finally:
        try:
            request(url, "POST", "/api/auth/logout", token, {})
        except (Error, OSError, ValueError, http.client.HTTPException):
            # A failed logout must not discard a newly issued one-time key.
            print("Warning: could not confirm dashboard logout.", file=sys.stderr)


def run(args):
    if args.command == "api" and args.action != "request":
        spec = Path(__file__).resolve().parents[1] / "docs" / "openapi.json"
        paths = json.loads(spec.read_text(encoding="utf-8"))["paths"]
        if args.action == "list":
            return {p: [m.upper() for m in spec if m != "parameters"] for p, spec in paths.items()}
        if args.path not in paths:
            raise Error("Unknown API path. Use api list for documented paths.")
        return paths[args.path]
    selected = contexts(args)
    if args.command == "context":
        return selected
    if args.command in ("models", "chat", "infer", "quota") or (args.command == "prompts" and args.action == "run"):
        return proxy(args, selected)
    return dashboard(args, selected)


if __name__ == "__main__":
    try:
        result = run(arguments())
        if result is not None:
            print(json.dumps(result, indent=2, allow_nan=False))
    except Error as exc:
        sys.exit(str(exc))
    except (getpass.GetPassWarning, EOFError):
        sys.exit("A private terminal or BLOODFROST_PASSWORD is required.")
    except (OSError, http.client.HTTPException) as exc:
        sys.exit(f"Connection or file error ({type(exc).__name__}).")
    except (KeyError, TypeError, ValueError, RecursionError):
        sys.exit("Invalid configuration, JSON input or gateway response.")
    except KeyboardInterrupt:
        sys.exit(130)
