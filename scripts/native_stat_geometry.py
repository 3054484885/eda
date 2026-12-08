"""Bounded native-word geometry candidates; never semantic fields."""
from copy import deepcopy
import json
import math
from pathlib import Path
import re

from jsonschema import Draft202012Validator

SCHEMA=Path(__file__).resolve().parents[1]/'knowledge/schemas/native-stat-geometry-v1.schema.json'
MAX_JSON=16*1024*1024
MAX_WORDS=20000
MAX_ROWS=512
MAX_COLS=128
SCALAR=re.compile(r'[+\-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+\-]?[0-9]+)?\Z')


def require(condition,reason):
    if not condition:raise ValueError(reason)


def bounded_json(value):
    def visit(v,depth=0):
        require(depth<=32,'JSON nesting budget')
        if v is None or type(v) in (str,bool,int):return
        if type(v) is float:
            require(math.isfinite(v),'Nonfinite JSON number');return
        if type(v) is list:
            for item in v:visit(item,depth+1)
        elif type(v) is dict:
            require(all(type(k) is str for k in v),'JSON string keys required')
            for item in v.values():visit(item,depth+1)
        else:raise ValueError('Native JSON types required')
    visit(value)
    require(len(json.dumps(value,ensure_ascii=True,allow_nan=False).encode('ascii'))<=MAX_JSON,'JSON byte budget')


def bbox(value):
    require(type(value) is list and len(value)==4,'Four-coordinate bbox required')
    require(all(type(v) in (int,float) and -1e6<=v<=1e6 and math.isfinite(v) for v in value),'Finite coordinate bounds')
    require(value[0]<value[2] and value[1]<value[3],'Positive bbox extents required')


def checked_word(w):
    require(type(w) is dict and set(w)=={'bbox','text','text_utf8_hex','native_block','native_line','native_word'},'Exact native word keys required')
    bbox(w['bbox'])
    require(type(w['text']) is str and 1<=len(w['text'])<=4096,'Native word text budget')
    require(type(w['text_utf8_hex']) is str and w['text_utf8_hex']==w['text'].encode('utf-8').hex(),'Native word UTF-8 identity mismatch')
    require(all(type(w[k]) is int and 0<=w[k]<=1000000 for k in ('native_block','native_line','native_word')),'Native word integer identity required')


def word(raw):
    require(type(raw) in (tuple,list) and len(raw)==8,'Native word tuple arity')
    value=dict(bbox=list(raw[:4]),text=raw[4],text_utf8_hex=raw[4].encode('utf-8').hex() if type(raw[4]) is str else None,
               native_block=raw[5],native_line=raw[6],native_word=raw[7])
    checked_word(value)
    return value


def schema():
    return json.loads(SCHEMA.read_bytes())


def validate_result(value):
    bounded_json(value)
    require(type(value) is dict,'Result object required')
    require(type(value.get('schema_version')) is int,'Integer schema version required')
    definition=schema()
    Draft202012Validator.check_schema(definition)
    Draft202012Validator(definition).validate(value)
    nested_words=value['native_table_words']+value['header_words']
    for row in value['rows']:
        nested_words+=row['unassigned_words']
        for column in row['columns'].values():nested_words+=column['words']
    for w in nested_words:
        checked_word(w)
    original=value['original_table']
    validate_input(original,value['native_table_words'])
    native=value['native_table_words']
    require(all(intersects(w,original['bbox']) for w in native),'Native word outside original table')
    require(all(w in native for w in nested_words),'Result word absent from complete native table words')
    if value['state']=='candidate-geometry-only':
        require(value['labels'] in (['MIN','MAX','UNIT'],['MIN','TYP','MAX','UNIT']),'Exact ordered statistic labels required')
        require(value['header_candidates']==1,'Unique candidate header required')
        header_index=value['header_row_index']
        require(type(header_index) is int and 0<=header_index<len(original['rows']),'Header row index outside original table')
        require([w['text'] for w in value['header_words']]==value['labels'],'Header words and labels mismatch')
        edges=value['x_edges']
        require(len(edges)==len(value['labels'])+1 and all(type(e) in (int,float) and math.isfinite(e) for e in edges)
                and all(a<b for a,b in zip(edges,edges[1:])),'Finite increasing column edges required')
        require([r['row_index'] for r in value['rows']]==list(range(header_index+1,len(original['rows']))),'Complete ordered original row coverage required')
    for row in value['rows']:
        index=row['row_index']
        require(type(index) is int and 0<=index<len(original['rows']),'Row index outside original table')
        require(row['original_row']==original['rows'][index] and row['original_row_cells']==original['row_cells'][index],'Original row provenance mismatch')
        require(row['row_y']==row_y(original['row_cells'][index]),'Original row span mismatch')
        require(set(row['columns'])==set(value['labels']),'Column set differs from declared labels')
        for label,col in row['columns'].items():
            if col['state']=='candidate':
                require(len(col['words'])==1 and col['lexical_value']==col['words'][0]['text'],'Candidate lexical value must equal single original word')
                text=col['lexical_value']
                require(text.isascii() and not any(c.isspace() for c in text),'Candidate must be single ASCII word')
                require(label=='UNIT' or SCALAR.fullmatch(text) is not None,'Candidate statistic must be scalar native text')


def inside(w,box):
    b=w['bbox']
    return b[0]>=box[0] and b[1]>=box[1] and b[2]<=box[2] and b[3]<=box[3]


def intersects(w,box):
    b=w['bbox']
    return b[0]<box[2] and b[2]>box[0] and b[1]<box[3] and b[3]>box[1]


def row_y(cells):
    real=[c for c in cells if c]
    if not real:return None
    lo,hi=max(c[1] for c in real),min(c[3] for c in real)
    return [lo,hi] if lo<hi else None


def classify_cell(words,issues,basis,unit=False):
    reasons=list(issues)
    if not words:reasons.append('no-native-word')
    if len(words)>1:reasons.append('multiple-native-words-in-cell')
    if len({(w['native_block'],w['native_line']) for w in words})>1:reasons.append('multiple-native-lines-in-cell')
    if any(not w['text'].isascii() for w in words):reasons.append('unicode-native-text-uninterpreted')
    if any(any(c.isspace() for c in w['text']) for w in words):reasons.append('whitespace-within-native-word')
    if not unit and any(SCALAR.fullmatch(w['text']) is None for w in words):reasons.append('non-scalar-native-text')
    return dict(state='candidate' if not reasons else 'unknown',lexical_value=words[0]['text'] if not reasons else None,
                words=deepcopy(words),reasons=sorted(set(reasons)),assignment_basis=basis if not reasons else 'unknown')


def validate_input(table,words):
    bounded_json([table,words])
    require(type(table) is dict and {'id','bbox','rows','row_cells'}<=set(table),'Table structure required')
    require(type(table['id']) is str and 1<=len(table['id'])<=256,'Table identity budget')
    bbox(table['bbox'])
    def table_cell(c):
        bbox(c)
        b=table['bbox']
        require(b[0]<=c[0]<c[2]<=b[2] and b[1]<=c[1]<c[3]<=b[3],'Original cell outside table bbox')
    require(type(table['rows']) is list and type(table['row_cells']) is list and len(table['rows'])==len(table['row_cells'])<=MAX_ROWS,'Row count budget or mismatch')
    for row,cells in zip(table['rows'],table['row_cells']):
        require(type(row) is list and type(cells) is list and len(row)==len(cells)<=MAX_COLS,'Column count budget or mismatch')
        require(all(v is None or type(v) is str and len(v)<=65536 for v in row),'Original cell text types')
        for c in cells:
            if c is not None:table_cell(c)
    if 'cells' in table:
        require(type(table['cells']) is list and len(table['cells'])<=MAX_ROWS*MAX_COLS,'Flat cell budget')
        for c in table['cells']:
            if c is not None:table_cell(c)
    require(type(words) is list and len(words)<=MAX_WORDS,'Native word count budget')
    identities=set()
    for w in words:
        checked_word(w)
        key=tuple(w[k] for k in ('native_block','native_line','native_word'))
        require(key not in identities,'Duplicate native word identity')
        identities.add(key)


def reliable_header(cells,header):
    found=[]
    for w in header:
        matches=[c for c in cells if c is not None and inside(w,c)]
        if len(matches)!=1:return None
        found.append(matches[0])
    if len({tuple(c) for c in found})!=len(found):return None
    if not all(c[1]==found[0][1] and c[3]==found[0][3] for c in found):return None
    if not all(a[2]==b[0] for a,b in zip(found,found[1:])):return None
    return found


def process_table(table,words):
    validate_input(table,words)
    candidates=[]
    spans=[row_y(c) for c in table['row_cells']]
    for row_index,cells in enumerate(table['row_cells']):
        y=spans[row_index]
        if not y:continue
        header=[w for w in words if w['text'] in ('MIN','TYP','MAX','UNIT') and inside(w,[table['bbox'][0],y[0],table['bbox'][2],y[1]])]
        header.sort(key=lambda w:w['bbox'][0])
        labels=[w['text'] for w in header]
        if labels not in (['MIN','MAX','UNIT'],['MIN','TYP','MAX','UNIT']):continue
        if max(w['bbox'][1] for w in header)>=min(w['bbox'][3] for w in header):continue
        if not all(a['bbox'][2]<b['bbox'][0] for a,b in zip(header,header[1:])):continue
        minimum_cells=[c for c in cells if c and c[0]<=header[0]['bbox'][0]<c[2]]
        # Without a unique left header cell, use the header word's own left
        # edge only as an unverified inference; never fabricate grid support.
        left=minimum_cells[0][0] if len(minimum_cells)==1 else header[0]['bbox'][0]
        edges=[left]+[(a['bbox'][2]+b['bbox'][0])/2 for a,b in zip(header,header[1:])]+[table['bbox'][2]]
        if not all(a<b for a,b in zip(edges,edges[1:])):continue
        candidates.append((row_index,header,edges,reliable_header(cells,header)))
    result=dict(schema_version=1,adapter='native-stat-geometry-v1',table_id=table['id'],original_table=deepcopy(table),
                native_table_words=[deepcopy(w) for w in words if intersects(w,table['bbox'])],parameter_role='unknown',engineering='unverified',
                state='unknown',reason='unique-simple-header-not-found',header_candidates=len(candidates),header_row_index=None,
                header_words=[],x_edges=[],labels=[],rows=[])
    if len(candidates)!=1:
        validate_result(result);return result
    header_index,header,edges,grid=candidates[0]
    labels=[w['text'] for w in header]
    result.update(state='candidate-geometry-only',reason=None,header_row_index=header_index,header_words=deepcopy(header),x_edges=edges,labels=labels)
    selected=[w for w in words if intersects(w,table['bbox'])]
    memberships={tuple(w[k] for k in ('native_block','native_line','native_word')):
                 [i for i,y in enumerate(spans) if i>header_index and y and inside(w,[edges[0],y[0],edges[-1],y[1]])] for w in selected}
    for index,cells in enumerate(table['row_cells']):
        if index<=header_index:continue
        y=spans[index];issues=[]
        stat_cells=[c for c in cells if c and c[2]>edges[0]]
        if y is None:issues.append('row-span-unknown')
        elif any(c[1]!=y[0] or c[3]!=y[1] for c in stat_cells):issues.append('vertically-merged-original-stat-cell')
        if not stat_cells:issues.append('missing-original-stat-row-cells')
        aligned=bool(grid and y and len(stat_cells)==len(grid) and all(sum(c is not None and c==[g[0],y[0],g[2],y[1]] for c in cells)==1 for g in grid))
        basis='grid-consistent' if aligned else 'inferred-unverified'
        assigned={label:[] for label in labels};unassigned=[]
        if y:
            area=[edges[0],y[0],edges[-1],y[1]]
            for w in selected:
                if not intersects(w,area):continue
                matches=[label for label,left,right in zip(labels,edges,edges[1:]) if inside(w,[left,y[0],right,y[1]])]
                key=tuple(w[k] for k in ('native_block','native_line','native_word'))
                if aligned:
                    originals=[label for label,g in zip(labels,grid) if inside(w,[g[0],y[0],g[2],y[1]])]
                    if originals!=matches:issues.append('original-grid-inference-conflict')
                if len(matches)!=1 or memberships[key]!=[index]:unassigned.append(deepcopy(w));continue
                assigned[matches[0]].append(w)
        if unassigned:issues.append('word-crosses-or-lacks-unique-column-row')
        issues=sorted(set(issues))
        output={label:classify_cell(assigned[label],issues,basis,unit=label=='UNIT') for label in labels}
        result['rows'].append(dict(row_index=index,original_row=deepcopy(table['rows'][index]),original_row_cells=deepcopy(cells),
                                   row_y=y,columns=output,unassigned_words=unassigned,reasons=issues))
    validate_result(result)
    return result
