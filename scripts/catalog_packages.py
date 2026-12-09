"""ADI static model/package table adapter; archived URLs are evidence, never executed."""
from collections import Counter
from copy import deepcopy
from html.parser import HTMLParser
import argparse
import json
from pathlib import Path
import re
from urllib.parse import urlsplit,urljoin

import evidence_base as eb
import kb
from enet_module_store import d_path,limited_bytes
import library_pin_correspondence as lpc
import ordering_candidates as ordering
from package_pins import active_chain
from verify_jlceda_probe import require,same_json

ROOT=Path(__file__).resolve().parents[1]
SCHEMA=ROOT/'knowledge/schemas/catalog-packages-v1.schema.json'
HEADERS=['Part Model','Pin/Package Drawing','Documentation','CAD Symbols, Footprints, and 3D Models']
MAX_BYTES=16*1024*1024


def safe_url(value):
    try:
        u=urlsplit(value)
        return bool(u.scheme=='https' and u.hostname and not u.username and not u.password and
                    not any(ord(c)<=32 or ord(c)==127 for c in value) and '\\' not in value)
    except ValueError:return False


class Tables(HTMLParser):
    """Conservative explicit-cell parser, retaining exact original row slices."""
    def __init__(self,text):
        super().__init__(convert_charrefs=True)
        self.text=text;self.offsets=[0];self.stack=[];self.tables=[];self.nodes=0
        for m in re.finditer('\n',text):self.offsets.append(m.end())

    def pos(self):
        line,col=self.getpos();return self.offsets[line-1]+col

    def handle_starttag(self,tag,attrs):
        self.nodes+=1;require(self.nodes<=200000,'HTML tag budget exceeded')
        duplicate_attrs=len(attrs)!=len({k for k,v in attrs})
        attrs=dict(attrs)
        if tag=='table':
            require(len(self.stack)<8 and len(self.tables)<256,'HTML table budget exceeded')
            if self.stack and self.stack[-1]['row'] is not None:self.stack[-1]['row']['unsupported']=True
            t=dict(index=len(self.tables),rows=[],row=None,cell=None)
            self.tables.append(t);self.stack.append(t);return
        if not self.stack:return
        t=self.stack[-1]
        if duplicate_attrs and t['row'] is not None:t['row']['unsupported']=True
        if tag in ('br','p','div','li') and t['cell'] is not None:
            t['cell']['text_parts'].append(' ')
            if t['cell']['link'] is not None:t['cell']['link']['text_parts'].append(' ')
        if tag=='tr':
            require(t['row'] is None,'Nested or unclosed row unsupported')
            require(len(t['rows'])<4096,'HTML row budget exceeded')
            t['row']=dict(start_char=self.pos(),cells=[],unsupported=duplicate_attrs)
        elif tag in ('td','th') and t['row'] is not None:
            require(t['cell'] is None,'Nested or unclosed cell unsupported')
            require(len(t['row']['cells'])<32,'HTML cell budget exceeded')
            if attrs.get('colspan','1')!='1' or attrs.get('rowspan','1')!='1':t['row']['unsupported']=True
            t['cell']=dict(kind=tag,text_parts=[],links=[],link=None)
        elif tag=='a' and t['cell'] is not None:
            if t['cell']['link'] is not None:t['row']['unsupported']=True
            link=dict(href=attrs.get('href'),text_parts=[])
            t['cell']['links'].append(link);t['cell']['link']=link
        elif tag in ('script','style','template') and t['row'] is not None:t['row']['unsupported']=True

    def handle_startendtag(self,tag,attrs):
        self.handle_starttag(tag,attrs)
        self.handle_endtag(tag)

    def handle_data(self,data):
        if not self.stack or self.stack[-1]['cell'] is None:return
        c=self.stack[-1]['cell'];c['text_parts'].append(data)
        if c['link'] is not None:c['link']['text_parts'].append(data)

    def handle_endtag(self,tag):
        if not self.stack:return
        t=self.stack[-1]
        if tag in ('p','div','li') and t['cell'] is not None:
            t['cell']['text_parts'].append(' ')
            if t['cell']['link'] is not None:t['cell']['link']['text_parts'].append(' ')
        if tag=='a' and t['cell'] is not None:t['cell']['link']=None
        elif tag in ('td','th') and t['row'] is not None:
            require(t['cell'] is not None and t['cell']['kind']==tag,'Cell closing mismatch')
            c=t['cell'];require(c['link'] is None,'Unclosed cell link unsupported')
            c['text']=' '.join(''.join(c.pop('text_parts')).split());c.pop('link')
            for link in c['links']:link['text']=' '.join(''.join(link.pop('text_parts')).split())
            t['row']['cells'].append(c);t['cell']=None
        elif tag=='tr':
            require(t['row'] is not None and t['cell'] is None,'Row closing mismatch')
            row=t['row'];row['end_char']=self.text.index('>',self.pos())+1
            row['raw_html']=self.text[row['start_char']:row['end_char']]
            t['rows'].append(row);t['row']=None
        elif tag=='table':
            require(t['row'] is None and t['cell'] is None,'Unclosed table rows unsupported')
            self.stack.pop()


def extract(raw,source_uri):
    require(len(raw)<=MAX_BYTES,'HTML byte budget exceeded')
    require(safe_url(source_uri) and urlsplit(source_uri).hostname in ('www.analog.com','analog.com'),
            'Explicit HTTPS ADI source URI required')
    text=raw.decode('utf-8-sig');parser=Tables(text);parser.feed(text);parser.close()
    require(not parser.stack,'Unclosed HTML table')
    selected=[];rows=[]
    for table in parser.tables:
        headers=table['rows'][0] if table['rows'] else None
        if not headers or [c['text'] for c in headers['cells']]!=HEADERS:continue
        require(not headers['unsupported'] and all(c['kind']=='th' for c in headers['cells']),'Explicit unspanned header cells required')
        selected.append(dict(index=table['index'],header=deepcopy(headers)))
        for index,row in enumerate(table['rows'][1:],1):
            cells=row['cells'];valid=not row['unsupported'] and len(cells)==4 and all(c['kind']=='td' for c in cells)
            code=cells[0]['text'] if cells else None
            links=cells[1]['links'] if len(cells)>1 else []
            drawing=[]
            for link in links:
                href=link['href'];absolute=urljoin(source_uri,href) if isinstance(href,str) else None
                href_ok=isinstance(href,str) and bool(href) and not href.startswith('#') and not any(ord(c)<=32 or ord(c)==127 for c in href) and '\\' not in href
                if href_ok and urlsplit(href).scheme:href_ok=safe_url(href)
                drawing.append(dict(**link,url=absolute,safe_https=bool(href_ok and absolute and safe_url(absolute))))
            candidate=valid and isinstance(code,str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9#._+/-]{0,127}',code) is not None and len(drawing)==1 and drawing[0]['safe_https'] and bool(drawing[0]['text'])
            rows.append(dict(table=table['index'],row=index,code=code,source_row=deepcopy(row),
                             drawing_links=drawing,state='catalog-link-candidate' if candidate else 'unresolved'))
    counts=Counter(r['code'] for r in rows if r['state']=='catalog-link-candidate')
    for row in rows:
        if row['state']=='catalog-link-candidate' and counts[row['code']]>1:row['state']='duplicate-code'
    return dict(tables=selected,rows=rows,counts=dict(tables=len(selected),rows=len(rows),candidates=sum(r['state']=='catalog-link-candidate' for r in rows)))


def _build(root,source_id,ordering_id):
    active_chain(root,source_id)
    source,path=eb.load_record(root,source_id)
    require(source['derived_from'] is None and source['kind']=='pipeline-run' and
            source.get('metadata',{}).get('role')=='catalog-page-html-v1','Original isolated catalog-page HTML source required')
    data=extract(limited_bytes(path,MAX_BYTES),source['source_uri'])
    orders=ordering.resolve(root,ordering_id)
    # Exact string join is cross-source evidence, not a vendor-family inference.
    joins=[]
    for i,row in enumerate(orders['rows']):
        hits=[j for j,r in enumerate(data['rows']) if r['code']==row['code']]
        if row['state']!='ordering-candidate':state='ordering-withheld'
        elif not hits:state='catalog-missing'
        elif len(hits)!=1:state='catalog-ambiguous'
        elif data['rows'][hits[0]]['state']!='catalog-link-candidate':state='catalog-withheld'
        else:state='exact-code-link-candidate'
        joins.append(dict(ordering_row=i,code=row['code'],catalog_rows=hits,state=state))
    deps={}
    for start in (source_id,ordering_id):
        current=start
        while current is not None:
            record,_=eb.load_record(root,current)
            deps[current]={k:record[k] for k in ('record_id','sha256','kind','license')}
            current=record.get('derived_from')
    value=dict(schema_version=1,adapter='catalog-packages-v1',source_record_id=source_id,source_sha256=source['sha256'],
               source_uri=source['source_uri'],ordering_record_id=ordering_id,ordering=orders,
               catalog=data,joins=joins,dependencies=[deps[k] for k in sorted(deps)],
               implementation_sha256=kb.file_digest(Path(__file__)),schema_sha256=kb.file_digest(SCHEMA),
               applicability='not-evaluated',completeness='not-proven',design_use='not-authorized',
               limitations=[
                   'Explicit static ADI table header adapter, not a general web or vendor parser.',
                   'Archived source URI is not independent publisher or retrieval-time authentication.',
                   'Exact order code joins are candidates; catalog and datasheet may represent different dates or revisions.',
                   'Package URL is an archived source link, not downloaded/verified content or electrical pinout applicability.',
                   'All original row cells/HTML/links retained; no scripts, URLs, CAD downloads or embedded instructions executed.',
                   'No current price, stock, lifecycle, automotive qualification, footprint validity or electrical design authorization.',
               ])
    eb.configuration_validator(SCHEMA).validate(value)
    require(len(eb.encode(value))<=32*1024*1024,'Catalog report byte budget exceeded')
    return value


def build(root,source_id,ordering_id):
    root=d_path(root);kb.checked_id(source_id);kb.checked_id(ordering_id)
    with eb.verification_scope(root):return deepcopy(_build(root,source_id,ordering_id))


def derive(root,source_id,ordering_id):
    root=d_path(root);value=build(root,source_id,ordering_id)
    rid=eb.save_artifact(root,value,f'run://catalog-packages-v1/{eb.identity(value)}','pipeline-run',source_id)
    return dict(record_id=rid,counts=value['catalog']['counts'],linked=sum(r['state']=='exact-code-link-candidate' for r in value['joins']),design_use='not-authorized')


def resolve(root,record_id):
    root=d_path(root);kb.checked_id(record_id)
    with eb.verification_scope(root):
        active_chain(root,record_id)
        record,path=eb.load_record(root,record_id)
        require(record['kind']=='pipeline-run','Expected catalog pipeline-run')
        value=kb.read_json_from_bytes(limited_bytes(path,32*1024*1024))
        eb.configuration_validator(SCHEMA).validate(value)
        require(record['derived_from']==value['source_record_id'],'Catalog parent mismatch')
        expected=_build(root,value['source_record_id'],value['ordering_record_id'])
        require(same_json(value,expected),'Catalog differs from full current replay')
        return expected


def query(root,record_id,code):
    require(isinstance(code,str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9#._+/-]{0,127}',code),'Exact nonblank code required')
    value=resolve(root,record_id)
    return dict(record_id=record_id,report=value,catalog_matches=[r for r in value['catalog']['rows'] if r['code']==code],
                joins=[r for r in value['joins'] if r['code']==code],design_use='not-authorized')


def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',required=True,type=Path)
    sub=p.add_subparsers(dest='command',required=True)
    a=sub.add_parser('derive');a.add_argument('--source',required=True);a.add_argument('--ordering',required=True)
    for name in ('resolve','query'):
        a=sub.add_parser(name);a.add_argument('--record',required=True);a.add_argument('--out',required=True,type=Path)
        if name=='query':a.add_argument('--code',required=True)
    a=p.parse_args()
    from jsonschema import ValidationError
    try:
        root=d_path(a.root)
        if a.command=='derive':result=derive(root,a.source,a.ordering)
        else:
            out=lpc.checked_output(root,d_path(a.out));require(not out.is_relative_to(root),'Output must stay outside explicit store')
            result=query(root,a.record,a.code) if a.command=='query' else resolve(root,a.record)
            out.parent.mkdir(parents=True,exist_ok=True)
            with out.open('xb') as stream:stream.write(eb.encode(result))
        print(json.dumps(dict(ok=True,**result) if a.command=='derive' else dict(ok=True,design_use='not-authorized')))
        return 0
    except (ValueError,OSError,KeyError,TypeError,RuntimeError,RecursionError,ValidationError) as exc:
        print(json.dumps(dict(ok=False,error=str(exc)),ensure_ascii=True));return 1


if __name__=='__main__':raise SystemExit(main())
