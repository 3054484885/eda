import sys
from pathlib import Path
import tempfile
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import pin_source_router as router
import evidence_base as eb
import pin_headers
import copy
from verify_pin_candidates import create_case


class PinSourceRouterTests(unittest.TestCase):
    def test_explicit_source_is_routed_without_writes(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / '.runtime') as folder:
            root=Path(folder)/'store'; sid, _, _=create_case(root,Path(folder))
            before={p.name:p.read_bytes() for p in (root/'records').iterdir()}
            out=router.route(root,sid,['01','A1'])
            self.assertEqual([r['adapter'] for r in out['results']],['explicit-pin-table-v1'])
            self.assertEqual(out['results'][0]['known'],3)
            self.assertEqual(out['header_state'],'not-archived')
            self.assertEqual(before,{p.name:p.read_bytes() for p in (root/'records').iterdir()})

    def test_package_route_is_opt_in_and_label_is_preserved(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / '.runtime') as folder:
            root=Path(folder)/'store'; sid, _, _=create_case(root,Path(folder))
            out=router.route(root,sid,[],package_label='QFN-test')
            self.assertEqual(out['package_label'],'QFN-test')
            self.assertEqual(out['results'][-1]['adapter'],'explicit-package-pin-table-v1')
            self.assertEqual(out['results'][-1]['report']['package_label'],'QFN-test')

    def test_archived_header_replayed_and_wrong_structure_rejected(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / '.runtime') as folder:
            root=Path(folder)/'store'; sid, doc, source=create_case(root,Path(folder))
            hid=pin_headers.derive(root,sid)['record_id']
            before={p.name:p.read_bytes() for p in (root/'records').iterdir()}
            out=router.route(root,sid,['01'],header_record_id=hid)
            self.assertEqual(out['header_state'],'record-replayed')
            self.assertEqual(out['results'][1]['report']['header_record_id'],hid)
            self.assertEqual(before,{p.name:p.read_bytes() for p in (root/'records').iterdir()})
            changed=copy.deepcopy(doc);changed['pages'][0]['blocks'][0]['text']+=' changed'
            other=eb.save_artifact(root,changed,'test://router/other','document-structure',source)
            with self.assertRaisesRegex(ValueError,'different structure'):
                router.route(root,other,header_record_id=hid)

    def test_invalid_request_and_package_conflict_rejected(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1] / '.runtime') as folder:
            root=Path(folder)/'store'; sid, _, _=create_case(root,Path(folder))
            for pins in (['01','01'],['1-2']):
                with self.assertRaises(ValueError):router.route(root,sid,pins)
            with self.assertRaisesRegex(ValueError,'conflicts'):
                router.route(root,sid,package_label='HSOP')


if __name__=='__main__': unittest.main()
