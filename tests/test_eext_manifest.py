import json
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


class EextManifestTests(unittest.TestCase):
    def test_header_menu_uses_official_page_keys_and_arrays(self):
        manifest = json.loads((ROOT / 'adapters/jlceda/eext-online-probe/extension.json').read_text(encoding='utf-8'))
        menus = manifest['headerMenus']
        allowed = {'home', 'blank', 'sch', 'symbol', 'pcb', 'footprint', 'pcbView', 'panel', 'panelView'}
        self.assertNotIn('schematic', menus)
        self.assertIn('sch', menus)
        self.assertTrue(all(key in allowed for key in menus))
        self.assertTrue(all(isinstance(value, list) for value in menus.values()))
        self.assertEqual(manifest['categories'], 'Project')
