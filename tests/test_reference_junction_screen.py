from pathlib import Path
import sys, unittest
import numpy as np
ROOT=Path(__file__).resolve().parents[1]; sys.path.insert(0,str(ROOT/'scripts'))
import reference_junction_screen as screen

class JunctionScreenTests(unittest.TestCase):
    def test_dark_and_clear_samples_are_distinct(self):
        gray=np.full((12,12),255,dtype=np.uint8); gray[5,5]=0
        dark=screen.screen_array(gray,5,5)
        clear=screen.screen_array(gray,1,1)
        self.assertEqual(dark['visual_state'],'dark-pixel-observed'); self.assertGreater(dark['dark_pixel_count'],0)
        self.assertEqual(clear['visual_state'],'no-dark-pixel-observed'); self.assertEqual(clear['dark_pixel_count'],0)
    def test_out_of_bounds_and_bad_inputs_fail_closed(self):
        gray=np.full((4,4),255,dtype=np.uint8)
        with self.assertRaises(ValueError): screen.screen_array(gray,0,0,radius=-1)
        with self.assertRaises(ValueError): screen.screen_array(gray,0,0,radius=17)
        with self.assertRaises(ValueError): screen.screen_array(gray,0,0,threshold=True)
        with self.assertRaises(ValueError): screen.screen_array(gray,20,20)
        with self.assertRaises(ValueError): screen.screen_array(gray.astype(float),1,1)
    def test_wire_only_and_dot_plus_wire_are_both_only_dark_observations(self):
        wire=np.full((17,17),255,dtype=np.uint8); wire[8,2:15]=0
        dot=wire.copy(); dot[6:11,6:11]=0
        wire_observation=screen.screen_array(wire,8,8)
        dot_observation=screen.screen_array(dot,8,8)
        self.assertEqual(wire_observation['visual_state'],'dark-pixel-observed')
        self.assertEqual(dot_observation['visual_state'],'dark-pixel-observed')
        self.assertGreaterEqual(dot_observation['dark_pixel_count'],wire_observation['dark_pixel_count'])

if __name__=='__main__': unittest.main()
