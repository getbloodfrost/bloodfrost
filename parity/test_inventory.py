import unittest

from inventory import changes, inventory


class InventoryTests(unittest.TestCase):
    def test_methods_not_tags(self):
        spec = {
            "paths": {
                "/sample": {
                    "parameters": [],
                    "head": {"tags": ["Users", "Teams"]},
                    "get": {"tags": ["Users"], "deprecated": True},
                    "post": {
                        "tags": ["Users"],
                        "x-mint": {"metadata": {"tag": "Enterprise"}},
                    },
                }
            }
        }
        book = inventory(spec)
        self.assertEqual(len(book), 3)
        self.assertEqual(book["POST /sample"]["edition"], "Enterprise")
        self.assertEqual(book["HEAD /sample"]["edition"], "unmarked")
        self.assertTrue(book["GET /sample"]["deprecated"])

    def test_shared_contract_change(self):
        def sample(kind):
            return inventory(
                {
                    "paths": {
                        "/a": {
                            "get": {
                                "responses": {
                                    "200": {"$ref": "#/components/responses/r"}
                                }
                            }
                        },
                        "/b": {"post": {}},
                    },
                    "components": {
                        "responses": {
                            "r": {
                                "content": {
                                    "application/json": {"schema": {"type": kind}}
                                }
                            }
                        }
                    },
                }
            )

        self.assertEqual(
            changes(sample("string"), sample("integer"))["changed"], ["GET /a"]
        )

    def test_cycle_and_no_external_resolution(self):
        node = {"$ref": "#/components/schemas/node"}
        spec = {
            "paths": {"/a": {"get": {"responses": node}}},
            "components": {"schemas": {"node": node}},
        }
        self.assertEqual(len(inventory(spec)), 1)
        node["$ref"] = "https://example.invalid/schema"
        with self.assertRaises(ValueError):
            inventory(spec)

    def test_global_security_affects_inherited_operations(self):
        spec = {"paths": {"/a": {"get": {}, "post": {"security": []}}}}
        old = inventory(spec)
        spec["security"] = [{"key": []}]
        self.assertEqual(changes(old, inventory(spec))["changed"], ["GET /a"])
