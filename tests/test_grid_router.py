import importlib.util
import json
from pathlib import Path
import unittest

SPEC = importlib.util.spec_from_file_location(
    "grid_router", Path(__file__).resolve().parents[1] / "experiments/pcb_routing/grid_router.py")
router = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(router)
ROOT = Path(__file__).resolve().parents[1]


class GridRouterTests(unittest.TestCase):
    def test_astar_avoids_inflated_obstacle_cells(self):
        blocked = {(3, y, 0) for y in range(7) if y != 5}
        result = router.route_astar(7, 7, blocked, set(), {(0, 3, 0)}, (6, 3, 0))
        self.assertIsNotNone(result)
        self.assertTrue(all(tuple(point) not in blocked for point in result["path"]))

    def test_layer_transition_counts_as_via_without_length(self):
        result = router.route_astar(5, 5, set(), set(), {(1, 1, 0)}, (1, 1, 2), via_cost=3)
        self.assertIsNotNone(result)
        self.assertEqual(result["vias"], 1)
        self.assertEqual(result["length_grid"], 0)
        self.assertEqual(result["cost"], 3)

    def test_fixture_routes_both_strategies_without_crossing_obstacles(self):
        case_path = ROOT / "experiments/pcb_routing/fixtures/4layer-obstacle-multinet.json"
        case = json.loads(case_path.read_text(encoding="utf-8"))
        blocked = {(x, y, int(layer)) for layer, cells in case["blocked"].items() for x, y in cells}
        result = router.run_case(case)
        for strategy in result["strategies"].values():
            self.assertEqual(strategy["totals"]["failed_pin_count"], 0)
            self.assertEqual(strategy["totals"]["routed_nets"], len(case["nets"]))
            for net in strategy["nets"]:
                for path in net["paths"]:
                    self.assertTrue(all(tuple(point) not in blocked for point in path["path"]))
        vector_length = result["strategies"]["vector-nearest"]["totals"]["length_mm"]
        cost_length = result["strategies"]["route-cost"]["totals"]["length_mm"]
        self.assertLess(cost_length, vector_length)
        self.assertAlmostEqual(vector_length - cost_length, 2.5, places=4)
        self.assertEqual(result["strategies"]["route-cost"]["totals"]["vias"], 1)


if __name__ == "__main__":
    unittest.main()
