"""Synthetic four-layer grid router for comparing multi-pin connection ordering.

This is a research baseline, not a PCB DRC engine. Obstacles must already be
inflated by copper width and clearance; the model has no electrical rules.
For an 8-neighbor grid, Euclidean distance is used as an A* lower bound;
point-to-point distance never authorizes a segment through a blocked cell.
"""
import argparse
import heapq
import itertools
import json
import math
from pathlib import Path
import sys

MOVES = ((1, 0), (0, 1), (-1, 0), (0, -1),
         (1, 1), (-1, 1), (-1, -1), (1, -1))


def heuristic(node, goal, via_cost):
    x, y, layer = node
    gx, gy, goal_layer = goal
    return math.hypot(gx - x, gy - y) + (via_cost if layer != goal_layer else 0.0)


def route_astar(width, height, blocked, via_blocked, starts, goal,
                via_cost=4.0, bend_cost=0.2, allowed_vias=None):
    """Return a minimum-cost path from any connected tree cell to one target."""
    starts = sorted(set(tuple(p) for p in starts))
    goal = tuple(goal)
    if not starts:
        return None
    allowed_vias = allowed_vias or {(a, b) for a in range(4) for b in range(4) if a != b}

    def in_bounds(x, y):
        return 0 <= x < width and 0 <= y < height

    def open_cell(x, y, layer):
        return in_bounds(x, y) and (x, y, layer) not in blocked

    if not open_cell(*goal):
        return None
    for start in starts:
        if not open_cell(*start):
            return None

    # Search state includes incoming direction so bend cost remains additive.
    counter = itertools.count()
    queue = []
    dist, parent = {}, {}
    for x, y, layer in starts:
        state = (x, y, layer, -1)
        dist[state] = 0.0
        parent[state] = None
        heapq.heappush(queue, (heuristic((x, y, layer), goal, via_cost), 0.0,
                               next(counter), state))

    expanded = 0
    final = None
    while queue:
        _f, cost, _serial, state = heapq.heappop(queue)
        if cost != dist.get(state):
            continue
        x, y, layer, last_dir = state
        expanded += 1
        if (x, y, layer) == goal:
            final = state
            break

        neighbors = []
        for direction, (dx, dy) in enumerate(MOVES):
            nx, ny = x + dx, y + dy
            if not open_cell(nx, ny, layer):
                continue
            if dx and dy and (not open_cell(x + dx, y, layer) or not open_cell(x, y + dy, layer)):
                continue
            move_cost = math.sqrt(2) if dx and dy else 1.0
            if last_dir not in (-1, direction):
                move_cost += bend_cost
            neighbors.append(((nx, ny, layer, direction), move_cost))
        if (x, y) not in via_blocked:
            for next_layer in range(4):
                if next_layer != layer and (layer, next_layer) in allowed_vias and open_cell(x, y, next_layer):
                    neighbors.append(((x, y, next_layer, last_dir), via_cost))

        for nxt, edge_cost in neighbors:
            new_cost = cost + edge_cost
            if new_cost < dist.get(nxt, math.inf):
                dist[nxt] = new_cost
                parent[nxt] = state
                point = nxt[:3]
                estimate = new_cost + heuristic(point, goal, via_cost)
                heapq.heappush(queue, (estimate, new_cost, next(counter), nxt))

    if final is None:
        return None
    states = []
    cursor = final
    while cursor is not None:
        states.append(cursor)
        cursor = parent[cursor]
    states.reverse()
    path = [state[:3] for state in states]
    vias = sum(a[2] != b[2] for a, b in itertools.pairwise(path))
    bends = 0
    prior_direction = None
    for a, b in itertools.pairwise(path):
        if a[2] != b[2]:
            continue
        direction = (b[0] - a[0], b[1] - a[1])
        if prior_direction is not None and direction != prior_direction:
            bends += 1
        prior_direction = direction
    length = sum(math.hypot(b[0] - a[0], b[1] - a[1])
                 for a, b in itertools.pairwise(path))
    return {"path": path, "cost": dist[final], "length_grid": length,
            "vias": vias, "bends": bends, "expanded": expanded}


def route_net(width, height, blocked, via_blocked, pins, strategy,
              via_cost=4.0, bend_cost=0.2, allowed_vias=None):
    pins = [tuple(pin) for pin in pins]
    if len(pins) < 2:
        return {"paths": [], "routed_pins": len(pins), "failed_pins": [],
                "length_grid": 0.0, "vias": 0, "bends": 0, "expanded": 0}
    tree = {pins[0]}
    pending = list(pins[1:])
    paths = []
    failed = []
    while pending:
        candidates = []
        if strategy == "vector-nearest":
            target = min(pending, key=lambda pin: (min(math.hypot(pin[0] - src[0], pin[1] - src[1])
                                                       for src in tree), pin))
            result = route_astar(width, height, blocked, via_blocked, tree, target,
                                 via_cost, bend_cost, allowed_vias)
            if result:
                candidates.append((result["cost"], target, result))
        elif strategy == "route-cost":
            for target in pending:
                result = route_astar(width, height, blocked, via_blocked, tree, target,
                                     via_cost, bend_cost, allowed_vias)
                if result:
                    candidates.append((result["cost"], target, result))
        else:
            raise ValueError(f"unknown strategy: {strategy}")

        if not candidates:
            failed.extend(pending)
            break
        _cost, target, result = min(candidates, key=lambda row: (row[0], row[1]))
        paths.append(result)
        tree.update(result["path"])
        pending.remove(target)

    return {
        "paths": paths,
        "routed_pins": len(pins) - len(failed),
        "failed_pins": [list(pin) for pin in failed],
        "length_grid": sum(path["length_grid"] for path in paths),
        "vias": sum(path["vias"] for path in paths),
        "bends": sum(path["bends"] for path in paths),
        "expanded": sum(path["expanded"] for path in paths),
    }


def run_case(case):
    width, height = case["width"], case["height"]
    blocked = {(x, y, int(layer)) for layer, cells in case.get("blocked", {}).items()
               for x, y in cells}
    via_blocked = {tuple(cell) for cell in case.get("via_blocked", [])}
    scale = case.get("grid_spacing_mm", 1.0)
    strategies = {}
    for strategy in ("vector-nearest", "route-cost"):
        occupied = set(blocked)
        nets = []
        for net in case["nets"]:
            result = route_net(width, height, occupied, via_blocked, net["pins"], strategy,
                               case.get("via_cost", 4.0), case.get("bend_cost", 0.2))
            nets.append({"name": net["name"], **result})
            for path in result["paths"]:
                # Zero-width, same-layer occupancy only; no clearance expansion here.
                occupied.update(tuple(point) for point in path["path"])
        strategies[strategy] = {
            "nets": nets,
            "totals": {
                "routed_nets": sum(not net["failed_pins"] for net in nets),
                "net_count": len(nets),
                "routed_pins": sum(net["routed_pins"] for net in nets),
                "failed_pin_count": sum(len(net["failed_pins"]) for net in nets),
                "length_mm": round(sum(net["length_grid"] for net in nets) * scale, 4),
                "vias": sum(net["vias"] for net in nets),
                "bends": sum(net["bends"] for net in nets),
                "expanded_states": sum(net["expanded"] for net in nets),
            },
        }
    return {
        "experiment": "synthetic-four-layer-grid-router-v1",
        "units": {"grid_spacing_mm": scale, "via_cost_grid_units": case.get("via_cost", 4.0)},
        "assumptions": [
            "Obstacle cells are assumed pre-inflated for width and clearance.",
            "Same-layer occupied trace cells block later nets; no clearance expansion is modeled.",
            "Through-via transitions can connect any pair of layers at one grid cell.",
            "No DRC, copper geometry, differential-pair, impedance, return-path, thermal, or manufacturing model is present.",
            "Only multi-pin connection ordering changes; both strategies use the same A* path cost.",
        ],
        "strategies": strategies,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        result = run_case(json.loads(args.input.read_text(encoding="utf-8")))
    except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        return 1
    rendered = json.dumps(result, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered + "\n", encoding="utf-8")
    print(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
