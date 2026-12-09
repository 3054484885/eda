"""Independent library trace interpretation; no captured JavaScript is executed."""
import math
from verify_jlceda_probe import require, same_json
from verify_jlceda_tree import tree_summary


def library_summary(value, request):
    require(isinstance(value, dict) and set(value) == {'schema_version','project_uuid','device_uuid','library_uuid','reads','state','error'}, 'Invalid library payload')
    require(type(value['schema_version']) in (int, float) and value['schema_version'] == 1 and value['state'] == 'captured' and value['error'] is None, 'Incomplete library payload')
    require(all(value[k] == request[k] for k in ('project_uuid','device_uuid','library_uuid')), 'Wrong library request')
    require(isinstance(value['reads'], list), 'Missing trace')
    rows = iter(value['reads'])

    def take(operation, args):
        row = next(rows, None)
        require(isinstance(row, dict) and set(row) == {'operation','args','state','value','error'}, 'Invalid trace row')
        require(row['operation'] == operation and same_json(row['args'], args) and row['state'] == 'captured' and row['error'] is None, 'Wrong read sequence or failed row')
        return row['value']

    def identity(v, uuid, library=None):
        require(isinstance(v, dict) and v.get('uuid') == uuid and (library is None or v.get('libraryUuid') == library), 'Wrong asset identity')

    project = take('project-before', [])
    identity(project, request['project_uuid'])
    tree_summary(dict(schema_version=1,project_uuid=request['project_uuid'],ready_before='ready',ready_after='ready',before=project,after=project), request['project_uuid'])
    require(take('ready-before', [request['project_uuid']]) == 'ready', 'Not ready')
    device_args = [request['device_uuid'],request['library_uuid']]
    device = take('device-before', device_args)
    identity(device, *device_args)
    association = device.get('association')
    require(isinstance(association, dict), 'Missing association')
    symbol, footprint = association.get('symbol'), association.get('footprint')
    for link in (symbol, footprint):
        require(isinstance(link, dict) and all(isinstance(link.get(k),str) and link[k] for k in ('uuid','libraryUuid')), 'Missing asset link')
    require(type(symbol.get('type')) in (int,float) and symbol['type'] == 2, 'Unsupported symbol type')
    for old, new in [('symbolUuid',symbol['uuid']),('symbolType',symbol['type']),('footprintUuid',footprint['uuid'])]:
        require(old not in association or same_json(association[old], new), 'Conflicting association')
    parts=device.get('subPartNames')
    require(isinstance(parts,list) and len(parts)<=128 and all(isinstance(p,str) and p for p in parts) and len(set(parts))==len(parts), 'Invalid parts')
    identity(take('symbol',[symbol['uuid'],symbol['libraryUuid']]),symbol['uuid'],symbol['libraryUuid'])
    shortages=[]

    def geometry(v, link, symbolic):
        identity(v,link['uuid'])
        items=v.get('pins' if symbolic else 'pads')
        require(isinstance(items,list), 'Unknown geometry inventory')
        if not items: shortages.append('empty-symbol-geometry' if symbolic else 'empty-footprint-geometry')
        ids=set();numbers=set()
        for item in items:
            require(isinstance(item,dict), 'Invalid geometry item')
            item_id=item.get('pinId' if symbolic else 'padId');number=item.get('pinNumber' if symbolic else 'padNumber')
            require(isinstance(item_id,str) and item_id and item_id not in ids and isinstance(number,str), 'Invalid item identity')
            ids.add(item_id)
            if not number or number in numbers:shortages.append('empty-or-duplicate-number')
            numbers.add(number)
            require(all(type(item.get(k)) in (int,float) and math.isfinite(item[k]) for k in ('x','y','rotation')), 'Invalid coordinates')

    for part in parts or [None]:
        args=[symbol['uuid'],symbol['libraryUuid']] + ([] if part is None else [part])
        g=take('symbol-geometry',args)
        geometry(g,symbol,True)
        require(part is None or g.get('subPartName') == part, 'Wrong subpart geometry')
    fp_args=[footprint['uuid'],footprint['libraryUuid']]
    identity(take('footprint',fp_args),*fp_args)
    geometry(take('footprint-geometry',fp_args),footprint,False)
    require(same_json(take('device-after',device_args),device), 'Changed device')
    require(same_json(take('project-after',[]),project), 'Changed project')
    require(take('ready-after',[request['project_uuid']]) == 'ready', 'Not ready after')
    require(next(rows,None) is None, 'Extra trace rows')
    return dict(state='captured',symbol_coordinate_unit='10-mil',footprint_coordinate_unit='mil',subpart_count=max(1,len(parts)),
                shortages=shortages,coverage='returned-assets-only',physical_pin_correspondence='not-proven',electrical_verification='not-run',design_use='not-authorized')
