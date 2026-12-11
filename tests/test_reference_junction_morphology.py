from pathlib import Path
import json, sys, unittest
import numpy as np
from jsonschema import Draft202012Validator, ValidationError
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'scripts'))
import reference_junction_morphology as morphology

class JunctionMorphologyTests(unittest.TestCase):
    def test_cross_baseline_and_local_residual_are_distinct(self):
        plain=np.full((41,41),255,dtype=np.uint8)
        plain[20,4:37]=0;plain[4:37,20]=0
        dot=plain.copy();dot[18:23,18:23]=0
        base=morphology.analyze_cross(plain,20,20)
        marked=morphology.analyze_cross(dot,20,20)
        self.assertEqual(base['analysis_state'],'cross-baseline-measured')
        self.assertEqual(base['unexplained_dark_pixel_count'],0)
        self.assertGreater(marked['unexplained_dark_pixel_count'],0)
    def test_no_contact_or_short_axis_support_stays_insufficient(self):
        gray=np.full((41,41),255,dtype=np.uint8);gray[20,16:25]=0
        out=morphology.analyze_cross(gray,20,20)
        self.assertEqual(out['analysis_state'],'insufficient-axis-support')
        self.assertIsNone(out['vertical_width_pixels'])
        self.assertEqual(out['center_dark_pixel_count'],5)
        self.assertIsNone(out['cross_model_pixel_count'])
        self.assertIsNone(out['unexplained_dark_pixel_count'])
    def test_nearby_parallel_lines_do_not_inflate_centerline_width(self):
        gray=np.full((41,41),255,dtype=np.uint8);gray[20,2:39]=0;gray[2:39,20]=0
        gray[16,2:39]=0;gray[24,2:39]=0;gray[2:39,16]=0;gray[2:39,24]=0
        out=morphology.analyze_cross(gray,20,20)
        self.assertEqual(out['horizontal_width_pixels'],1)
        self.assertEqual(out['vertical_width_pixels'],1)
        self.assertEqual(out['unexplained_dark_pixel_count'],0)

    def test_center_residual_window_is_local_while_dot_remains_unexplained(self):
        gray=np.full((41,41),255,dtype=np.uint8)
        gray[20,2:39]=0;gray[2:39,20]=0
        gray[16,2:39]=0;gray[24,2:39]=0
        gray[2:39,16]=0;gray[2:39,24]=0
        plain=morphology.analyze_cross(gray,20,20)
        marked=gray.copy();marked[18:23,18:23]=0
        dot=morphology.analyze_cross(marked,20,20)
        self.assertEqual(plain['sample_bbox_pixel'],[18,18,23,23])
        self.assertEqual(plain['unexplained_dark_pixel_count'],0)
        self.assertGreater(dot['unexplained_dark_pixel_count'],0)
    def test_boundary_and_parameter_validation(self):
        gray=np.full((10,10),255,dtype=np.uint8)
        with self.assertRaises(ValueError):morphology.analyze_cross(gray,10,5)
        with self.assertRaises(ValueError):morphology.analyze_cross(gray,5,5,center_radius=9,probe_radius=8)
        with self.assertRaises(ValueError):morphology.analyze_cross(gray.astype(float),5,5)

    def test_unresolved_point_has_null_measurements_and_schema_rejects_zero_forgery(self):
        schema=json.loads(morphology.SCHEMA.read_text(encoding='utf-8'))
        contact_schema=schema['properties']['frames']['items']['properties']['leads']['items']['properties']['contacts']['items']
        validate=Draft202012Validator(contact_schema).validate
        contact=dict(partner_stroke_id='s2',geometry_kind='interior-crossing-proximity',point_pdf=None,
            **morphology._unresolved_measurement(),marker_state='not-assessed',electrical_connection='unknown')
        validate(contact)
        forged=dict(contact,center_dark_pixel_count=0,cross_model_pixel_count=0,unexplained_dark_pixel_count=0,
            horizontal_support_offsets=0,vertical_support_offsets=0,sample_bbox_pixel=[0,0,0,0])
        with self.assertRaises(ValidationError):validate(forged)
    def test_schema_requires_null_residual_when_axis_model_is_unavailable(self):
        schema=json.loads(morphology.SCHEMA.read_text(encoding='utf-8'))
        contact_schema=schema['properties']['frames']['items']['properties']['leads']['items']['properties']['contacts']['items']
        validate=Draft202012Validator(contact_schema).validate
        contact=dict(partner_stroke_id='s2',geometry_kind='interior-crossing-proximity',point_pdf=[1,1],
            analysis_state='insufficient-axis-support',horizontal_width_pixels=None,horizontal_support_offsets=0,
            vertical_width_pixels=None,vertical_support_offsets=1,center_dark_pixel_count=2,cross_model_pixel_count=None,
            unexplained_dark_pixel_count=None,sample_bbox_pixel=[0,0,3,3],marker_state='not-assessed',electrical_connection='unknown')
        validate(contact)
        with self.assertRaises(ValidationError):validate(dict(contact,unexplained_dark_pixel_count=2))
    def test_schema_rejects_insufficient_support_disguised_as_measured_cross(self):
        schema=json.loads(morphology.SCHEMA.read_text(encoding='utf-8'))
        contact_schema=schema['properties']['frames']['items']['properties']['leads']['items']['properties']['contacts']['items']
        validate=Draft202012Validator(contact_schema).validate
        contact=dict(partner_stroke_id='s2',geometry_kind='interior-crossing-proximity',point_pdf=[1,1],
            analysis_state='cross-baseline-measured',horizontal_width_pixels=1,horizontal_support_offsets=0,
            vertical_width_pixels=None,vertical_support_offsets=3,center_dark_pixel_count=2,cross_model_pixel_count=9,
            unexplained_dark_pixel_count=1,sample_bbox_pixel=[0,0,3,3],marker_state='not-assessed',electrical_connection='unknown')
        with self.assertRaises(ValidationError):validate(contact)

if __name__=='__main__':unittest.main()
