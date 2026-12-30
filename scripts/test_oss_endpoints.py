"""Loopback HTTP checks for gateway endpoint routing, telemetry and log delivery."""
import json
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from integration_test import start_gateway, http_json, http_raw


def check(binary, stateful):
    events = []
    calls = []

    class Service(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        def log_message(self, *args):
            pass

        def do_POST(self):
            raw = self.rfile.read(int(self.headers['Content-Length']))
            for name in ('traceparent', 'tracestate', 'baggage'):
                assert name not in self.headers, (name, self.path)
            if self.path.startswith('/collect/'):
                assert self.headers['Authorization']=='Bearer fixture-export'
                events.append((self.path, raw))
                reply = b'{}'
            else:
                calls.append((self.path, json.loads(raw), self.headers.get('Authorization')))
                reply = b'{"ok":true,"usage":{"input_tokens":8,"output_tokens":5,"total_tokens":13}}'
            if self.path == '/v1/audio/speech':
                reply = bytes(range(256))*512
            if self.path == '/v1/responses' and json.loads(raw).get('stream'):
                reply = b'data: {"type":"response.completed","response":{"usage":{"input_tokens":11,"output_tokens":7,"total_tokens":18}}}\n\n'
            self.send_response(200)
            if reply.startswith(b'data:'):
                self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Content-Length', str(len(reply)))
            self.end_headers()
            self.wfile.write(reply)

    with ThreadingHTTPServer(('127.0.0.1', 0), Service) as server, tempfile.TemporaryDirectory() as td:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'
        config = Path(td) / 'config.json'
        config.write_text(json.dumps({
            'state_dir': td if stateful else '',
            'upstreams': [{'name': 'u', 'addr': base, 'api_key_env': 'TEST_UPSTREAM_KEY'}],
            'routes': [{'model': 'public', 'targets': [{'upstream': 'u', 'model': 'private'}]}],
            'telemetry': {'otlp_endpoint': base+'/collect', 'clickhouse_endpoint': base+'/collect/logs',
                          'otlp_token_env':'TEST_EXPORT_KEY', 'clickhouse_token_env':'TEST_EXPORT_KEY'},
        }))
        for invalid in ['', 'https://user@example.com','http://example.test/?bad=1','https://bad host','file:///tmp/collector']:
            bad=Path(td)/'invalid.json'
            spec=json.loads(config.read_text())
            spec['telemetry']['otlp_endpoint']=invalid
            bad.write_text(json.dumps(spec))
            assert subprocess.run([binary,'--validate-config',bad],capture_output=True,timeout=5).returncode!=0
            startup = subprocess.run([binary, "--config", bad], capture_output=True, timeout=5)
            assert startup.returncode == 2 and b"telemetry" in startup.stderr and b"invalid.json" in startup.stderr, startup
            assert not invalid or invalid.encode() not in startup.stderr
        for contents in ("{", json.dumps({"listen": "no-port"})):
            bad.write_text(contents)
            startup = subprocess.run([binary, "--config", bad], capture_output=True, timeout=5)
            assert startup.returncode == 2 and b"invalid.json" in startup.stderr, startup
        for field in ("otlp_token_env", "clickhouse_token_env"):
            spec = json.loads(config.read_text())
            spec["telemetry"][field] = "TEST_MISSING_TOKEN"
            bad.write_text(json.dumps(spec))
            for invalid in (None, "", "private-value with space", "private-value\nmore"):
                env = {"TEST_EXPORT_KEY": "fixture-export"}
                if invalid is not None:
                    env["TEST_MISSING_TOKEN"] = invalid
                startup = subprocess.run([binary, "--config", bad], env=env, capture_output=True, timeout=5)
                assert startup.returncode and field.encode() in startup.stderr and b"TEST_MISSING_TOKEN" in startup.stderr
                assert not any(v in startup.stdout + startup.stderr for v in (b"private-value", b"fixture-export"))
        export_key = "fixture-export\r\n" if stateful else "fixture-export"
        with start_gateway(binary, ['--config', str(config)], {'TEST_UPSTREAM_KEY': 'fixture-upstream','TEST_EXPORT_KEY':export_key}) as (port, _):
            headers = {}
            if stateful:
                creds = {'email':'test@example.test','password':'own-test-password'}
                assert http_json(port,'POST','/api/auth/bootstrap',creds)[0]==201
                admin = {'Authorization':'Bearer '+http_json(port,'POST','/api/auth/login',creds)[2]['token']}
                team = http_json(port,'POST','/api/teams',{'name':'analytics','allowed_models':['public']},admin)[2]
                key = http_json(port,'POST','/api/virtual-keys',{'name':'usage','team_id':team['id']},admin)[2]
                headers = {'Authorization':'Bearer '+key['key']}
                assert http_json(port,'POST','/v1/responses',{'model':'public'})[0]==401
            trace_id = '4bf92f3577b34da6a3ce929d0e0e4736'
            parent_id = '00f067aa0ba902b7'
            valid = f'00-{trace_id}-{parent_id}-01'
            contexts = [
                {'TraceParent': valid, 'tracestate': 'vendor=private-state', 'baggage': 'user=private-baggage'},
                {'traceparent': valid[:-2] + '00'},
                {'traceparent': valid, 'TraceParent': valid},
                {'traceparent': valid + ', ' + valid},
                {'traceparent': valid.upper()},
                {'traceparent': valid.replace(parent_id, '0' * 16)},
                {'traceparent': valid.replace(trace_id, '0' * 32)},
                {'traceparent': valid.replace('00-', 'ff-', 1)},
            ]
            for context in contexts:
                assert http_json(port, 'POST', '/v1/chat/completions',
                                 {'model': 'public', 'messages': []}, {**headers, **context})[0] == 200
            paths = ['responses', 'completions', 'images/generations',
                     'moderations', 'rerank', 'chat/completions', 'embeddings',
                     'responses/input_tokens', 'responses/compact', 'ocr', 'decisions',
                     'videos']
            for name in paths:
                path = '/v1/'+name
                payload = {'input':'never-export-me','model':'public'}
                status, _, reply = http_json(port, 'POST', path, payload, headers)
                assert status == 200 and reply['ok'], (name, status, reply)
                assert calls[-1] == (path, dict(payload, model='private'), 'Bearer fixture-upstream'), calls[-1]
            status, _, raw = http_raw(port, 'POST', '/v1/audio/speech', payload, headers)
            assert status == 200 and raw == bytes(range(256))*512
            if stateful:
                capped = http_json(port,'POST','/api/virtual-keys',{'name':'capped','team_id':team['id'],
                    'limits':[{'window_seconds':60,'max_cost_microusd':1}]},admin)[2]
                capheaders = {'Authorization':'Bearer '+capped['key']}
                status, _, data = http_json(port,'POST','/v1/images/generations',payload,capheaders)
                assert status==403 and data['error']['type']=='unsupported_unit_pricing', (status,data)
            assert http_raw(port,'POST','/v1/not-supported',payload,headers)[0]==404
            for sdk in ('openai','litellm','langchain','pydanticai','cursor','typesafe'):
                assert http_json(port,'GET','/'+sdk+'/v1/models',headers=headers)[0]==200
                sdk_headers = headers
                if stateful:
                    sdk_headers = {('api-key' if sdk=='openai' else 'x-goog-api-key'):key['key']}
                for suffix in ('/v1/chat/completions','/chat/completions'):
                    code, _, _ = http_json(port,'POST','/'+sdk+suffix,payload,sdk_headers)
                    assert code==200 and calls[-1][0]=='/v1/chat/completions', (sdk,suffix,code)
            assert http_json(port,'POST','/openai/v1/chat/completions?beta=true',payload,headers)[0]==200
            assert calls[-1][0]=='/v1/chat/completions'
            status, _, reply = http_raw(port,'POST','/openai/v1/responses',dict(payload,stream=True),headers)
            assert status==200 and b'response.completed' in reply
            assert 'stream_options' not in calls[-1][1]
            assert http_raw(port,'POST','/openai/api/auth/bootstrap',payload,headers)[0]==404
            deadline = time.monotonic()+6
            while time.monotonic() < deadline and sum(len(raw.splitlines())-1 for p,raw in events if p=='/collect/logs') < len(calls):
                time.sleep(.05)
            records = dict(events)
            assert all(b'never-export-me' not in body and b'fixture-export' not in body and b'fixture-upstream' not in body and b'bfrost_' not in body for _,body in events)
            span = json.loads(records['/collect/v1/traces'])['resourceSpans'][0]['scopeSpans'][0]['spans'][0]
            assert len(span['traceId'])==32 and len(span['spanId'])==16
            spans = [item for path, raw in events if path == '/collect/v1/traces'
                     for item in json.loads(raw)['resourceSpans'][0]['scopeSpans'][0]['spans']]
            assert len(spans) == len(calls)
            for i, child in enumerate(spans[:2]):
                assert child['traceId'] == trace_id and child['parentSpanId'] == parent_id, child
                assert child['spanId'] != parent_id and len(child['spanId']) == 16
                assert child['flags'] & 1 == 1 - i
            assert len({item['spanId'] for item in spans}) == len(spans)
            assert all(item['traceId'] != trace_id and 'parentSpanId' not in item for item in spans[2:])
            for path, raw in events:
                assert b'private-state' not in raw and b'private-baggage' not in raw
                if path != '/collect/v1/traces':
                    assert trace_id.encode() not in raw and parent_id.encode() not in raw
            assert int(span['endTimeUnixNano'])>=int(span['startTimeUnixNano'])>0
            metrics = json.loads(records['/collect/v1/metrics'])['resourceMetrics'][0]['scopeMetrics'][0]['metrics']
            assert 'bloodfrost.requests' in {m['name'] for m in metrics}
            all_rows = [json.loads(row) for p,raw in events if p=='/collect/logs' for row in raw.splitlines()[1:]]
            assert len(all_rows)==len(calls), (len(all_rows),len(calls))
            assert any(row['prompt_tokens']==row['completion_tokens']==0 for row in all_rows)
            assert all_rows[-1]['prompt_tokens']==11 and all_rows[-1]['completion_tokens']==7, all_rows[-1]
            body = records['/collect/logs']
            assert body.startswith(b'INSERT INTO bloodfrost_logs FORMAT JSONEachRow\n')
            assert any(json.loads(row)['model']=='public' for row in body.splitlines()[1:])
        server.shutdown()


if __name__ == '__main__':
    for stateful in (False, True):
        check(Path(sys.argv[1]).resolve(), stateful)
    print('OSS endpoints and telemetry passed')
