"""Read Auctioneer Forever's compressed Lua tables as data. Never run Lua.
Python 3.10+ standard library. All buyouts are integer copper for the entire lot.
"""
import argparse, csv, gzip, json, re, hashlib
from collections import Counter, defaultdict
from pathlib import Path
from datetime import datetime
from typing import NamedTuple
from fractions import Fraction

class Lot(NamedTuple):
    row:int
    item:int
    name:str
    size:int
    buyout:int
    quality:int
    flag:int
    seen:int
    time_bucket:int
    bid:int
    min_bid:int
    seller:str  # Empty for compatibility with the original CSV layout.
    link:str

    @property
    def live(self):
        return self.buyout>0 and not (self.flag & (2|64|128))

    @property
    def unit(self):
        return Fraction(self.buyout,self.size)

def meta(path,key='_Alliance'):
    # Read the key's statistics independent of the saved file modification time.
    lines=[]
    with path.open(encoding='utf-8-sig') as f:
        for line in f:
            if line.strip()==f'["{key}"] = {{': break
        else: raise ValueError(f'{key} missing in file')
        for line in f:
            if line.strip()=='["ropes"] = {': break
            if len(line)>100000: raise ValueError('Unexpected scan layout')
            lines.append(line)
    s=''.join(lines)
    def read(field,block=s):
        m=re.search(r'\["'+field+r'"\]\s*=\s*([^,\s]+)',block)
        if m is None: raise ValueError(f'No {field} for {key}')
        return m[1].strip('"')
    if read('image')!='rope': raise ValueError('Expected rope format')
    block=s.split('[0] = {')[-1]
    a={k:int(read(k,block)) for k in ['startTime','endTime','scanCount','currentCount','filteredCount','LastFullScan','ImageUpdated']}
    if (a['endTime']!=a['LastFullScan'] or a['ImageUpdated']!=a['endTime'] or
        read('wasIncomplete',block)!='false' or read('wasGetAll',block)!='true'):
        raise ValueError('Image is not the last completed full scan')
    return dict(a,key=key,local_end=datetime.fromtimestamp(a['endTime']).astimezone().isoformat())

def listings(path,key='_Alliance'):
    """Decode both levels of quoting and validate rows against CoreConst.lua (27 fields)."""
    n=0
    with path.open(encoding='utf-8-sig') as f:
        for line in f:
            if line.strip()==f'["{key}"] = {{': break
        else: raise ValueError(key)
        for line in f:
            if line.strip()=='["ropes"] = {': break
        for line in f:
            line=line.strip()
            if line in ['},','}']: return
            line=re.sub(r'^\[\d+\]\s*=\s*','',line)
            raw=json.loads(line.removesuffix(','))
            if not raw.startswith('return {{') or not raw.endswith('},}'):
                raise ValueError('Unsupported rope')
            for cols in csv.reader(raw[9:-3].split('},{'),escapechar='\\',doublequote=False,strict=True):
                n+=1
                if len(cols)!=28 or cols[-1]!='':
                    raise ValueError(f'Row {n} has unexpected fields: {len(cols)}')
                def num(i): return int(cols[i-1]) if cols[i-1]!='nil' else 0
                lot=Lot(n,num(23),cols[8],num(11),num(17),num(12),num(21),num(8),
                        num(7),num(18),num(15),'',cols[0])  # Never retain seller (field 20).
                i=re.search(r'\|Hitem:(\d+)',lot.link)
                if lot.size<=0 or (i and int(i[1])!=lot.item): raise ValueError(f'Bad lot {n}')
                yield lot
    raise ValueError('Truncated scan')

def parse(path,out,key='_Alliance'):
    a=meta(path,key)
    out.mkdir(parents=True,exist_ok=True)
    m=defaultdict(list)
    flags=Counter()
    rows=0
    tmp=out/'listings.tmp.gz'
    with gzip.open(tmp,'wt',encoding='utf-8',newline='',compresslevel=3) as f:
        w=csv.writer(f)
        w.writerow(Lot._fields+('unit_copper','eligible'))
        for lot in listings(path,key):
            rows+=1
            flags[lot.flag]+=1
            if lot.live: m[lot.item].append(lot)
            w.writerow((*lot, str(lot.unit) if lot.buyout else '',int(lot.live)))
    if rows!=a['currentCount'] or a!=meta(path,key):
        raise ValueError(f'Scan changed or count mismatch: {rows} vs {a["currentCount"]}')
    tmp.replace(out/'listings.csv.gz')
    a.update(rows=rows,flags=dict(flags),buyouts=sum(map(len,m.values())),items=len(m),
             sha256=hashlib.sha256(path.read_bytes()).hexdigest())
    (out/'scan.json').write_text(json.dumps(a,indent=2),encoding='utf-8')
    with (out/'market.csv').open('w',encoding='utf-8-sig',newline='') as f:
        w=csv.writer(f)
        w.writerow(['item','first_name','buyout_lots','units','lowest_unit_copper','units_at_low','cheapest_whole_lot_copper'])
        for item,lots in sorted(m.items()):
            lots.sort(key=lambda l:(l.unit,l.row))
            low=lots[0].unit
            w.writerow([item,lots[0].name,len(lots),sum(l.size for l in lots),str(low),
                        sum(l.size for l in lots if l.unit==low),min(l.buyout for l in lots)])
    return a,m

def reload_market(out,ids=None):
    m=defaultdict(list)
    with gzip.open(out/'listings.csv.gz','rt',encoding='utf-8',newline='') as f:
        r=csv.reader(f)
        next(r)
        for fields in r:
            if fields[-1]=='1' and (ids is None or int(fields[1]) in ids):
                l=Lot(*(x if k in (2,11,12) else int(x) for k,x in enumerate(fields[:13])))
                m[l.item].append(l)
    for lots in m.values(): lots.sort(key=lambda l:(l.unit,l.row))
    return json.loads((out/'scan.json').read_text(encoding='utf-8')),m

def take(lots,qty):
    """Cheapest exact commodity purchase. Returns (lot,units taken) pairs or raises."""
    if qty<0: raise ValueError(qty)
    result=[]
    for lot in lots:
        if not qty: break
        if lot.buyout%lot.size: raise ValueError(f'Check commodity status for {lot.name}')
        q=min(qty,lot.size)
        result.append((lot,q))
        qty-=q
    if qty: raise ValueError(f'Short by {qty} units')
    return result

def quote(lots,qty):
    return sum(q*(l.buyout//l.size) for l,q in take(lots,qty))

def money(c):
    if c<0: return '-'+money(-c)
    return (f'{c//10000}g ' if c>=10000 else '')+f'{c//100%100:02d}s {c%100:02d}c'

def craft(m,product,yield_count,ingredients,crafts=1,fixed=0,cut=5):
    """Indicative margin at lowest asking price. Fixed cost in copper per craft."""
    if not m.get(product) or min(crafts,yield_count)<1 or not 0<=cut<=100:
        raise ValueError('Need output buyouts, positive quantities and a valid AH cut')
    parts={i:quote(m[i],n*crafts) for i,n in ingredients.items()}
    cost=sum(parts.values())+fixed*crafts
    price=m[product][0].unit
    gross=price*yield_count*crafts
    return dict(inputs_copper=parts,cost_copper=cost,ask_copper=str(price),
                net_margin_copper=int(gross*(100-cut)/100)-cost)

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--file',type=Path)
    p.add_argument('--key',default='_Alliance')
    p.add_argument('--out',type=Path,default=Path('exports')/'auctioneer')
    p.add_argument('--quote',nargs=2,type=int,metavar=('ID','QTY'))
    p.add_argument('--craft',type=Path,help='JSON with product, yield_count, ingredients and optional fixed, cut, crafts')
    args=p.parse_args()
    if args.quote:
        i,n=args.quote
        a,m=reload_market(args.out,{i})
        print(a['local_end'],money(quote(m[i],n)))
        for l,q in take(m[i],n): print(l.name,q,'of',l.size,'@',l.unit,'copper, row',l.row)
    elif args.craft:
        d=json.loads(args.craft.read_text(encoding='utf-8-sig'))
        d['ingredients']={int(i):n for i,n in d['ingredients'].items()}
        a,m=reload_market(args.out,set(d['ingredients'])|{d['product']})
        print(a['local_end'],craft(m,**d))
    elif args.file:
        print(parse(args.file,args.out,args.key)[0])
    else:
        p.error('Supply --file for a full scan, or --quote / --craft for a parsed export.')
