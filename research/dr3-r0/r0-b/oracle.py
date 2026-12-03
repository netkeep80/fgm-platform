"""B1 independent mathematical oracle for admitted exact rational point fixtures.
Not a production validator or ray oracle. Non-square sphere samples fail closed.
Invalid inputs use predeclared single-fault expected codes, not this interpreter.
"""
from fractions import Fraction as Q
from math import isqrt

def rational(x):
    if isinstance(x, bool):
        raise ValueError("boolean is not numeric")
    return Q(x)

def vector(xs):
    return tuple(map(rational, xs))

def sqrt_exact(x):
    n, d = isqrt(x.numerator), isqrt(x.denominator)
    if n*n != x.numerator or d*d != x.denominator:
        raise ValueError("UNRESOLVED_NUMERIC: non-square sphere probe")
    return Q(n,d)

def field(expr, p):
    if expr["op"] == "smooth_union":
        a,b = (field(expr[k],p) for k in ("left","right"))
        width = rational(expr["width"])
        strength = min(width,-field(expr["allowed"],p),
                       field(expr["protected"],p) if "protected" in expr else width)
        gap=abs(a-b)
        return min(a,b) if strength<=0 or gap>=strength else min(a,b)-strength/4*(1-gap/strength)**2
    assert expr["op"] == "program"
    nodes = {n["id"]:n for n in expr["program"]["nodes"]}
    def val(k):
        n=nodes[k]
        v=n["value"] if n["op"]=="constant" else expr["parameters"][k]
        return vector(v) if n["type"]=="vec3" else rational(v)
    def ev(k, x):
        n=nodes[k]; op=n["op"]
        if op=="box":
            return max(abs(a)-b for a,b in zip(x,val(n["halfSize"])))
        if op=="sphere":
            return sqrt_exact(sum(a*a for a in x))-val(n["radius"])
        if op=="translate":
            return ev(n["field"],tuple(a-b for a,b in zip(x,val(n["offset"]))))
        if op=="material":
            return ev(n["field"],x)
        if op=="volume":
            return x[0]/2+x[1]/4-1
        a,b=ev(n["left"],x),ev(n["right"],x)
        return {"union":min(a,b),"intersection":max(a,b),"subtract":max(a,-b)}[op]
    return ev(expr["program"]["root"],p)

def sample(pkg, p, pose=None):
    p=vector(p)
    if pose:
        shift=tuple((a-b)/rational(pose["scale"]) for a,b in zip(p,vector(pose["translation"])))
        p=tuple(sum(rational(pose["rotation"][i][j])*shift[i] for i in range(3)) for j in range(3))
    values=[(field(c["field"],p),c) for c in pkg["model"]["contributions"]]
    value=min(v for v,_ in values)
    winners=[c for v,c in values if v<0]
    winner=min(winners,key=lambda c:(-c["priority"],c["id"])) if winners else None
    return {"value":str(value),"sign":(value>0)-(value<0),
            "material":winner["material"] if winner else "-",
            "contributor":winner["id"] if winner else "-"}


# B2a O-H: global spatial arrangement; independent actual open-cell samples.
def b2_oracle(pkg, ray):
    from itertools import product
    from fractions import Fraction as Q
    cs=pkg["model"]["contributions"]
    assert len(cs)==1
    c=cs[0]; expr=c["field"]
    assert expr["op"]=="program"
    nodes={n["id"]:n for n in expr["program"]["nodes"]}
    leaves=[]
    def val(k):
        n=nodes[k]
        return tuple(map(Q,n["value"] if n["op"]=="constant" else expr["parameters"][k]))
    def expand(k, offset, path, polarity):
        n=nodes[k]; op=n["op"]
        if op=="box":
            h=val(n["halfSize"]); assert all(v>0 for v in h)
            lo=tuple(a-b for a,b in zip(offset,h)); hi=tuple(a+b for a,b in zip(offset,h))
            i=len(leaves); leaves.append((k,path,polarity,lo,hi)); return ("box",i)
        if op=="translate":
            return expand(n["field"],tuple(a+b for a,b in zip(offset,val(n["offset"]))),path+["field"],polarity)
        if op=="material": return expand(n["field"],offset,path+["field"],polarity)
        assert op in ("union","intersection","subtract")
        return (op,expand(n["left"],offset,path+["left"],polarity),
                expand(n["right"],offset,path+["right"],-polarity if op=="subtract" else polarity))
    graph=expand(expr["program"]["root"],(Q(0),)*3,[],1)
    assert len(leaves)<=16
    planes=sorted({(a,b[a]) for _,_,_,lo,hi in leaves for b in (lo,hi) for a in range(3)})
    def field_at(g,p):
        op=g[0]
        if op=="box":
            _,_,_,lo,hi=leaves[g[1]]
            return max(max(lo[a]-p[a],p[a]-hi[a]) for a in range(3))
        l,r=field_at(g[1],p),field_at(g[2],p)
        return min(l,r) if op=="union" else max(l,-r if op=="subtract" else r)
    def key(g): return [g[0],str(g[1])]
    o=tuple(map(Q,ray["o"])); d=tuple(map(Q,ray["d"]))
    near,far=map(Q,(ray["near"],ray["far"])); assert any(d) and 0<=near<far<=256
    def at(t):
        p=tuple(a+t*b for a,b in zip(o,d))
        z=[g for g in planes if p[g[0]]==g[1]]
        sectors=[]
        for bits in product((-1,1),repeat=len(z)):
            q=list(p)
            for (a,c0),side in zip(z,bits):
                # Actual adjacent arrangement cell midpoint, not a symbolic sign evaluator.
                ds=[abs(c1-c0) for a1,c1 in planes if a1==a and (c1-c0)*side>0]
                q[a]+=side*(min(ds)/2 if ds else Q(1))
            v=field_at(graph,q); assert v!=0
            sectors.append([list(bits),-1 if v<0 else 1])
        signs={s[1] for s in sectors}
        kind="BOUNDARY" if len(signs)==2 else "INTERIOR" if -1 in signs else "EXTERIOR"
        support=[]
        table={tuple(b):v for b,v in sectors}
        for i,g in enumerate(z):
            sides=set()
            for b,v in sectors:
                if b[i]!=-1: continue
                other=list(b);other[i]=1
                v2=table[tuple(other)]
                if v!=v2: sides.add(1 if v==-1 else -1)
            if sides: support.append([key(g),sorted(sides)])
        witnesses=[]
        for k,path,polarity,lo,hi in leaves:
            if all(lo[a]<=p[a]<=hi[a] for a in range(3)):
                for a in range(3):
                    for side,c0 in ((-1,lo[a]),(1,hi[a])):
                        if p[a]==c0: witnesses.append(["i",c["id"],k,path,[],polarity,[a,str(c0)],side])
        active=[w for w in witnesses if any(w[6]==s[0] for s in support)]
        return {"t":str(t),"point":list(map(str,p)),"kind":kind,"zeroGroups":list(map(key,z)),
                "sectors":sectors,"support":support,"zeroWitnessSet":witnesses,"boundaryPrimitiveId":active,
                "normal":support[0] if kind=="BOUNDARY" and len(support)==1 and len(support[0][1])==1 else None,
                "material":c["material"] if kind=="BOUNDARY" else None,
                "contributor":c["id"] if kind=="BOUNDARY" else None}
    ts=sorted({near,far}|{(b-o[a])/d[a] for a,b in planes if d[a] and near<=(b-o[a])/d[a]<=far})
    events=[at(t) for t in ts if t>0]
    intervals=[{"lo":str(a),"hi":str(b),"sample":at((a+b)/2)} for a,b in zip(ts,ts[1:])]
    hit=next((e for e in events if e["kind"]=="BOUNDARY"),None)
    status="UNSUPPORTED_RAY_ON_SURFACE" if any(v["sample"]["kind"]=="BOUNDARY" for v in intervals) else "HIT" if hit else "MISS"
    return {"status":status,"hit":hit if status=="HIT" else None,"events":events,"intervals":intervals}

# B2b.1: exact world box arrangement, independent scalar-field interpreter.
def b2b_oracle(scene, packages, ray):
    from fractions import Fraction as F
    from itertools import product
    import hashlib, json
    def canonical(x):
        return json.dumps(x, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()
    snapshot=hashlib.sha256(canonical(scene)).hexdigest()
    inst={i['id']:i for i in scene['instances']}
    def local(i,p):
        a=inst[i]; t=list(map(F,a['translation'])); s=F(a['scale']); R=a['rotation']
        return tuple(sum(R[j][k]*(p[j]-t[j]) for j in range(3))/s for k in range(3))
    def leaf(i,sp,pol):
        a=inst[i]; pkg=packages[a['package']]; rows=[]
        for c in pkg['model']['contributions']:
            expr=c['field']; assert expr['op']=='program'
            ns={n['id']:n for n in expr['program']['nodes']}; path=[]; offset=[F(0)]*3
            k=expr['program']['root']
            while ns[k]['op'] in ('translate','material'):
                n=ns[k]
                if n['op']=='translate':
                    v=ns[n['offset']]; offset=[x+F(y) for x,y in zip(offset,v['value'] if v['op']=='constant' else expr['parameters'][v['id']])]
                k=n['field'];path.append('field')
            n=ns[k]; assert n['op']=='box'
            v=ns[n['halfSize']]; half=list(map(F,v['value'] if v['op']=='constant' else expr['parameters'][v['id']]))
            assert all(x>0 for x in half)
            R=a['rotation']; s=F(a['scale']);t=list(map(F,a['translation']))
            center=[t[j]+s*sum(R[j][l]*offset[l] for l in range(3)) for j in range(3)]
            h=[s*sum(abs(R[j][l])*half[l] for l in range(3)) for j in range(3)]
            rows.append((i,c['id'],k,tuple(path),tuple(sp),pol,tuple(x-y for x,y in zip(center,h)),tuple(x+y for x,y in zip(center,h)),c['material'],c['priority']))
        return rows
    def solve(expr, namespace):
        leaves=[]
        def expand(e,sp=(),pol=1):
            if isinstance(e,str):
                ix=list(range(len(leaves),len(leaves)+len(packages[inst[e]['package']]['model']['contributions'])))
                leaves.extend(leaf(e,sp,pol));return ('package',ix)
            op,l,r=e
            return (op,expand(l,sp+('left',),pol),expand(r,sp+('right',),-pol if op=='subtract' else pol))
        graph=expand(expr)
        planes=sorted({(j,b[j]) for l in leaves for b in (l[6],l[7]) for j in range(3)})
        def evaluate(g,p):
            if g[0]=='package':
                vals=[]
                for k in g[1]:
                    l=leaves[k];v=max(max(l[6][j]-p[j],p[j]-l[7][j]) for j in range(3))
                    vals.append((v,l))
                return min(v for v,l in vals),{(l[0],l[1],l[8],l[9]) for v,l in vals if v<0}
            op=g[0];lv,lc=evaluate(g[1],p);rv,rc=evaluate(g[2],p)
            value=min(lv,rv) if op=='union' else max(lv,-rv if op=='subtract' else rv)
            return value,(lc if op=='subtract' else lc|rc) if value<0 else set()
        o=tuple(map(F,ray['o']));d=tuple(map(F,ray['d']));near,far=map(F,(ray['near'],ray['far']))
        def at(t):
            p=tuple(a+t*b for a,b in zip(o,d));zg=[(j,x) for j,x in planes if p[j]==x]
            sectors=[]; winners=set()
            for bits in product((-1,1),repeat=len(zg)):
                v=list(p)
                for (j,x),side in zip(zg,bits):
                    ds=[abs(y-x) for k,y in planes if k==j and (y-x)*side>0]
                    v[j]+=side*(min(ds)/2 if ds else F(1))
                f,owners=evaluate(graph,v);assert f!=0
                w=min(owners,key=lambda x:(-x[3],x[0],x[1])) if f<0 else None
                if w is not None:winners.add(w)
                sectors.append([list(bits),-1 if f<0 else 1,list(w) if w is not None else None])
            signs={s[1] for s in sectors};kind='BOUNDARY' if len(signs)==2 else 'INTERIOR' if -1 in signs else 'EXTERIOR'
            table={tuple(b):v for b,v,_ in sectors};sup=[]
            for i,g in enumerate(zg):
                sides=set()
                for b,v,_ in sectors:
                    if b[i]!=-1:continue
                    other=list(b);other[i]=1;v2=table[tuple(other)]
                    if v!=v2:sides.add(1 if v==-1 else -1)
                if sides:sup.append([[g[0],str(g[1])],sorted(sides)])
            ws=[]
            for i,c,k,pp,sp,pol,lo,hi,_,_ in leaves:
                if all(lo[j]<=p[j]<=hi[j] for j in range(3)):
                    for j in range(3):
                        for side,x in ((-1,lo[j]),(1,hi[j])):
                            if p[j]==x:ws.append((i,c,k,pp,sp,pol,j,x,side))
            ws.sort(); active=[w for w in ws if [w[6],str(w[7])] in [s[0] for s in sup]]
            def wire(w):return [*w[:3],list(w[3]),list(w[4]),w[5],[w[6],str(w[7])],w[8]]
            sig=[snapshot,scene['mode'],sup,[wire(w) for w in active]] if kind=='BOUNDARY' else None
            hitkey=[sig,list(map(str,p))] if sig is not None else None
            owner_rows=sorted(winners) if sig is not None else []
            gp=p if namespace=='world' else local(namespace,p)
            addresses=[[namespace,'1',lev,[str(x*(2**lev)//1) for x in gp]] for lev in range(3)] if sig is not None else []
            return {'t':str(t),'point':list(map(str,p)),'kind':kind,'zeroGroups':[[j,str(x)] for j,x in zg],
                    'rank':len(zg),'minor':1,'sectors':sectors,'support':sup,'zeroWitnessSet':[wire(w) for w in ws],
                    'boundaryPrimitiveId':[wire(w) for w in active],
                    'coincident':any(sum(w[6]==s[0][0] and str(w[7])==s[0][1] for w in active)>1 for s in sup),
                    'normal':sup[0] if sig is not None and len(sup)==1 and len(sup[0][1])==1 else None,
                    'owners':[list(w) for w in owner_rows], 'ownerStatus':('AMBIGUOUS_OWNER' if len(owner_rows)>1 else 'UNIQUE') if sig is not None else None,
                    'objectInstanceId':sorted({w[0] for w in owner_rows}), 'globalHitKey':hitkey,
                    'addresses':addresses,'boundaryFragmentId':[[hitkey,a] for a in addresses]}
        ts=sorted({near,far}|{(x-o[j])/d[j] for j,x in planes if d[j] and near<=(x-o[j])/d[j]<=far})
        events=[at(t) for t in ts if t>0]; intervals=[{'lo':str(a),'hi':str(b),'sample':at((a+b)/2)} for a,b in zip(ts,ts[1:])]
        hit=next((e for e in events if e['kind']=='BOUNDARY'),None)
        status='UNSUPPORTED_RAY_ON_SURFACE' if any(i['sample']['kind']=='BOUNDARY' for i in intervals) else 'HIT' if hit else 'MISS'
        return {'status':status,'hit':hit if status=='HIT' else None,'events':events,'intervals':intervals}
    if scene['mode']=='world':return solve(scene['expr'],'world')
    parts={i:solve(i,i) for i in sorted(inst)}
    hs=[r['hit'] for r in parts.values() if r['status']=='HIT']
    def order(h):
        w=min(h['owners'],key=lambda x:(-x[3],x[0],x[1]));return (F(h['t']),-w[3],w[0],w[1])
    status='UNSUPPORTED_RAY_ON_SURFACE' if any(r['status']=='UNSUPPORTED_RAY_ON_SURFACE' for r in parts.values()) else 'HIT' if hs else 'MISS'
    return {'status':status,'hit':min(hs,key=order) if status=='HIT' else None,'parts':parts}
# END B2B1 ORACLE

# Integrated research entrypoint. Separate lexical namespace keeps B1/B2a/B2b.1 functions unchanged.
def b2b_fragment_cli(argv):
    from types import SimpleNamespace
    PACKAGES={}
    # B2b.2 independent planar surface extraction: regular closed box scene.
    from fractions import Fraction as Q
    from itertools import product
    from bisect import bisect_right
    import hashlib,json,sys,pathlib

    def canonical(x):return json.dumps(x,sort_keys=True,separators=(',',':'),ensure_ascii=True).encode()
    def sha(b):return hashlib.sha256(b).hexdigest()
    def floor(x):return x.numerator//x.denominator
    class Extract:
        def __init__(self,scene,packages,expr,namespace):
            self.scene=scene;self.ns=namespace;self.instances={i['id']:i for i in scene['instances']};self.leaves=[]
            self.graph=self.compile(expr)
            self.planes=[sorted({b[k] for l in self.leaves for b in (l['lo'],l['hi'])}) for k in range(3)]
            # Fixed h=1, level 0 in namespace. World coordinates of its grid planes.
            i=self.instances.get(namespace);self.step=Q(i['scale']) if i else Q(1);self.origin=list(map(Q,i['translation'])) if i else [Q(0)]*3
            self.axes=[]
            for k,ps in enumerate(self.planes):
                a=floor((ps[0]-self.origin[k])/self.step)-1;b=floor((ps[-1]-self.origin[k])/self.step)+2
                self.axes.append(sorted(set(ps)|{self.origin[k]+self.step*j for j in range(a,b+1)}))
            self.cells={}
            for idx in product(*(range(len(a)-1) for a in self.axes)):
                p=[(self.axes[k][j]+self.axes[k][j+1])/2 for k,j in enumerate(idx)]
                self.cells[idx]=self.evaluate(self.graph,p)
            self.patches=[]
            for k,ax in enumerate(self.axes):
                other=[a for a in range(3) if a!=k]
                for n,x in enumerate(ax[1:-1],1):
                    for u,v in product(*(range(len(self.axes[a])-1) for a in other)):
                        idx=[0]*3;idx[other[0]]=u;idx[other[1]]=v;idx[k]=n-1;l=self.cells[tuple(idx)];idx[k]=n;r=self.cells[tuple(idx)]
                        if bool(l)==bool(r):continue
                        lo=[Q(0)]*3;hi=[Q(0)]*3;lo[k]=hi[k]=x
                        for a,j in zip(other,(u,v)):lo[a]=self.axes[a][j];hi[a]=self.axes[a][j+1]
                        mid=[(a+b)/2 for a,b in zip(lo,hi)];g=self.grid(mid)
                        cell=tuple(floor(a) for a in g)
                        self.patches.append((k,x,1 if l else -1,tuple(lo),tuple(hi),cell))
            self.minidx=[min((p[5][k] for p in self.patches),default=0) for k in range(3)]
            self.maxidx=[max((p[5][k] for p in self.patches),default=0) for k in range(3)]
        def grid(self,p):
            if self.ns=='world':return p
            i=self.instances[self.ns];v=[x-y for x,y in zip(p,self.origin)];return [sum(i['rotation'][j][k]*v[j] for j in range(3))/self.step for k in range(3)]
        def compile(self,e,sp=(),pol=1):
            if not isinstance(e,str):
                op,l,r=e
                if op not in ('union','intersection','subtract'):raise ValueError('UNSUPPORTED_SCENE_OP')
                return op,self.compile(l,sp+('left',),pol),self.compile(r,sp+('right',),-pol if op=='subtract' else pol)
            i=self.instances[e];parts=[]
            for c in PACKAGES[i['package']]['model']['contributions']:
                f=c['field']
                if f['op']!='program':raise ValueError('UNSUPPORTED_FIELD')
                nodes={n['id']:n for n in f['program']['nodes']};count=0
                owner=(e,c['id'],c['material'],c['priority'])
                def vec(key):
                    v=nodes[key]
                    if v['type']!='vec3' or v['op'] not in ('constant','parameter'):raise ValueError('UNSUPPORTED_VECTOR')
                    x=v['value'] if v['op']=='constant' else f['parameters'][key]
                    if len(x)!=3:raise ValueError('UNSUPPORTED_VECTOR')
                    return tuple(map(Q,x))
                def walk(key,off,path,sign,ancestors):
                    nonlocal count
                    if key in ancestors:raise ValueError('CYCLIC_PROGRAM')
                    n=nodes[key];op=n['op'];stack=ancestors|{key}
                    if op in ('translate','material'):
                        if op=='translate':off=tuple(a+b for a,b in zip(off,vec(n['offset'])))
                        return walk(n['field'],off,path+('field',),sign,stack)
                    if op in ('union','intersection','subtract'):
                        return op,walk(n['left'],off,path+('left',),sign,stack),walk(n['right'],off,path+('right',),-sign if op=='subtract' else sign,stack)
                    if op!='box':raise ValueError('UNSUPPORTED_PRIMITIVE')
                    count+=1
                    if count>16:raise ValueError('OCCURRENCE_LIMIT')
                    h=vec(n['halfSize'])
                    if not all(v>0 for v in h):raise ValueError('NONPOSITIVE_BOX')
                    s=Q(i['scale']);t=list(map(Q,i['translation']));R=i['rotation']
                    corners=[tuple(t[a]+s*sum(R[a][b]*(off[b]+h[b]*bits[b]) for b in range(3)) for a in range(3)) for bits in product((-1,1),repeat=3)]
                    leaf={'lo':tuple(min(p[a] for p in corners) for a in range(3)),'hi':tuple(max(p[a] for p in corners) for a in range(3)),'id':(e,c['id'],key,path,sp,sign),'owner':owner}
                    index=len(self.leaves);self.leaves.append(leaf);return 'box',index
                parts.append((owner,walk(f['program']['root'],(Q(0),)*3,(),pol,set())))
            return 'package',parts
        def evaluate(self,g,p):
            def inside(n):
                op=n[0]
                if op=='box':
                    l=self.leaves[n[1]]
                    return all(a<x<b for a,x,b in zip(l['lo'],p,l['hi']))
                l,r=inside(n[1]),inside(n[2])
                return l or r if op=='union' else l and r if op=='intersection' else l and not r
            if g[0]=='package':return frozenset(owner for owner,graph in g[1] if inside(graph))
            a=self.evaluate(g[1],p);b=self.evaluate(g[2],p)
            return a|b if g[0]=='union' else (a|b if a and b else frozenset()) if g[0]=='intersection' else a if not b else frozenset()
        def groups(self,n):
            buckets=[[] for _ in range(n**3)]
            for patch in self.patches:
                ix=[min(n-1,(patch[5][k]-self.minidx[k])*n//(self.maxidx[k]-self.minidx[k]+1)) for k in range(3)]
                buckets[(ix[0]*n+ix[1])*n+ix[2]].append(patch)
            return buckets
        @staticmethod
        def cross(p,o,d,near,far):
            k,x,side,lo,hi,cell=p
            if d[k]:
                t=(x-o[k])/d[k]
                if near<=t<=far and t>0 and all(a<=u+t*v<=b for a,b,u,v in zip(lo,hi,o,d)):return t,t
            elif o[k]==x:
                a,b=near,far
                for j in range(3):
                    if d[j]:
                        ts=sorted(((lo[j]-o[j])/d[j],(hi[j]-o[j])/d[j]));a=max(a,ts[0]);b=min(b,ts[1])
                    elif not lo[j]<=o[j]<=hi[j]:return None
                if a<=b and b>0:return a,b
            return None
        def certificate(self,t,p,incident):
            # Exposed face atoms supply support; all incident negative arrangement cells supply owner set.
            sup={}
            for k,x,side,*_ in incident:sup.setdefault((k,x),set()).add(side)
            support=[[[k,str(x)],sorted(s)] for (k,x),s in sorted(sup.items())]
            ws=[]
            for l in self.leaves:
                if all(a<=x<=b for a,x,b in zip(l['lo'],p,l['hi'])):
                    for k in range(3):
                        for s,x in ((-1,l['lo'][k]),(1,l['hi'][k])):
                            if p[k]==x:ws.append((*l['id'],k,x,s))
            active=sorted(w for w in ws if (w[6],w[7]) in sup)
            def wire(w):return [*w[:3],list(w[3]),list(w[4]),w[5],[w[6],str(w[7])],w[8]]
            choices=[]
            for ax,x in zip(self.axes,p):
                j=bisect_right(ax,x)-1
                choices.append([j-1,j] if ax[j]==x else [j])
            owners=set()
            for idx in product(*choices):
                c=self.cells.get(idx,())
                if c:owners.add(min(c,key=rank))
            sig=[sha(canonical(self.scene)),self.scene['mode'],support,list(map(wire,active))];key=[sig,list(map(str,p))]
            addr=[[self.ns,'1',lev,[str(floor(x*2**lev)) for x in self.grid(p)]] for lev in range(3)]
            return dict(t=str(t),point=list(map(str,p)),support=support,zeroWitnessSet=list(map(wire,sorted(ws))),boundaryPrimitiveId=list(map(wire,active)),owners=[list(w) for w in sorted(owners)],globalHitKey=key,addresses=addr,boundaryFragmentId=[[key,a] for a in addr])
        def trace(self,ray,n,reverse):
            o=list(map(Q,ray['o']));d=list(map(Q,ray['d']));near,far=map(Q,(ray['near'],ray['far']));hits=[]
            buckets=self.groups(n)
            for group in (reversed(buckets) if reverse else buckets):
                for patch in (reversed(group) if reverse else group):
                    v=self.cross(patch,o,d,near,far)
                    if v:hits.append((v,patch))
            if any(a<b for (a,b),p in hits):return {'status':'UNSUPPORTED_RAY_ON_SURFACE','hit':None}
            if not hits:return {'status':'MISS','hit':None}
            t=min(a for (a,b),p in hits);p=[a+t*b for a,b in zip(o,d)]
            return {'status':'HIT','hit':self.certificate(t,p,[patch for (a,b),patch in hits if a==t])}
    def rank(w):return -w[3],w[0],w[1]
    FIELDS=['t','point','support','zeroWitnessSet','boundaryPrimitiveId','owners','globalHitKey','addresses','boundaryFragmentId']
    def projection(r):return {'status':r['status'],'hit':{k:r['hit'][k] for k in FIELDS} if r['hit'] else None}
    # Replay integrity is independent of geometry and must also run under -O.
    def replay_ids(rows):
        if not isinstance(rows,list) or not rows:
            raise ValueError('REPLAY_EMPTY_ROWS')
        ids=[r.get('id') if isinstance(r,dict) else None for r in rows]
        if any(not isinstance(i,str) or not i for i in ids):
            raise ValueError('REPLAY_INVALID_ID')
        if len(set(ids))!=len(ids):raise ValueError('REPLAY_DUPLICATE_ID')
        return ids
    def replay_inputs(rows,refs):
        ids=replay_ids(rows);refids=replay_ids(refs)
        if len(ids)!=len(refids):raise ValueError('REPLAY_ROW_COUNT')
        if ids!=refids:raise ValueError('REPLAY_ROW_IDENTITY')
        return ids
    def replay_outputs(rows,ids,refs,mode):
        if replay_ids(rows)!=ids:raise ValueError('REPLAY_OUTPUT_ROWS')
        layouts=('coarse','fine','mixed');groups=(1,8,64)
        keys={'global':('groups','reverse'),'local':('layout','reverse'),
              'c02':('layout','groups','reverse')}[mode]
        axes={'global':(groups,(False,True)), 'local':(layouts,(False,True)),
              'c02':(layouts,groups,(False,True))}[mode]
        want=list(product(*axes))
        for row,ref in zip(rows,refs,strict=True):
            variants=row['variants'];expected=projection(ref['reference'])
            if not isinstance(variants,list) or len(variants)!=len(want):
                raise ValueError('REPLAY_VARIANT_COUNT')
            got=[tuple(v[k] for k in keys) for v in variants]
            if got!=want or any(type(v['reverse']) is not bool or ('groups' in keys and type(v['groups']) is not int) for v in variants):
                raise ValueError('REPLAY_VARIANT_IDENTITY')
            if row['expected']!=expected or row['pass'] is not all(v['result']==expected for v in variants):
                raise ValueError('REPLAY_RESULT_IDENTITY')
    def global_main(root, output):
        root=pathlib.Path(root);frozen=json.loads((root/'manifest.json').read_bytes());PACKAGES.clear()
        for name,desc in frozen['packages'].items():
            raw=(root/desc['file']).read_bytes();assert sha(raw)==desc['raw_sha256'];PACKAGES[name]=json.loads(raw)
        reference=json.loads((root/'reference.json').read_bytes());scenes=frozen['scenes'];cache={};stats={};rows=[]
        ids=replay_inputs(frozen['rows'],reference)
        for row,ref in zip(frozen['rows'],reference,strict=True):
            assert row['id']==ref['id'];name=row['scene'];scene=scenes[name]
            if name not in cache:
                cache[name]=[Extract(scene,PACKAGES,scene['expr'],'world')] if scene['mode']=='world' else [Extract(scene,PACKAGES,i['id'],i['id']) for i in scene['instances']]
                stats[name]=[{'namespace':x.ns,'patches':len(x.patches),'cells':len(x.cells),'nonempty_groups':[sum(bool(g) for g in x.groups(n)) for n in (1,2,4)]} for x in cache[name]]
            expected=projection(ref['reference']);variants=[]
            for n in (1,2,4):
                for rev in (False,True):
                    rr=[x.trace(row['ray'],n,rev) for x in (reversed(cache[name]) if rev else cache[name])];hs=[r['hit'] for r in rr if r['status']=='HIT'];status='UNSUPPORTED_RAY_ON_SURFACE' if any(r['status']=='UNSUPPORTED_RAY_ON_SURFACE' for r in rr) else 'HIT' if hs else 'MISS'
                    hit=min(hs,key=lambda h:(Q(h['t']),*min(map(rank,h['owners'])))) if status=='HIT' else None
                    variants.append({'groups':n**3,'reverse':rev,'result':{'status':status,'hit':hit}})
            rows.append({'id':row['id'],'pass':all(v['result']==expected for v in variants),'expected':expected,'variants':variants})
        replay_outputs(rows,ids,reference,'global')
        report={'rows':rows,'stats':stats};b=canonical(report);pathlib.Path(output).write_bytes(b);print(json.dumps({'sha256':sha(b),'rows':len(rows),'variants':len(rows)*6,'pass':sum(r['pass'] for r in rows),'failed':[r['id'] for r in rows if not r['pass']],'patches':sum(x['patches'] for a in stats.values() for x in a)}))

    F=SimpleNamespace(Extract=Extract,sha=sha,canonical=canonical,floor=floor,rank=rank,projection=projection,PACKAGES=PACKAGES)
    """B2b.3: local adaptive planar extraction, separate from global arrangement.
    Each leaf cube intersects supports with its own bounds; no global labelled cell
    array or pre-extracted global patch list is consulted for candidate geometry.
    """
    from fractions import Fraction as Q
    from itertools import product, combinations
    from collections import defaultdict
    from bisect import bisect_left, bisect_right
    import hashlib,json,pathlib,sys


    class Local(F.Extract):
        def __init__(self, scene, packages, expr, namespace, layout):
            self.scene=scene; self.ns=namespace
            self.instances={i['id']:i for i in scene['instances']}; self.leaves=[]
            self.graph=self.compile(expr)
            self.planes=[sorted({b[k] for l in self.leaves for b in (l['lo'],l['hi'])}) for k in range(3)]
            i=self.instances.get(namespace); self.step=Q(i['scale']) if i else Q(1)
            self.origin=list(map(Q,i['translation'])) if i else [Q(0)]*3
            self.R=i['rotation'] if i else [[1,0,0],[0,1,0],[0,0,1]]
            # Project the bounding box only to enumerate a padded finite cover.
            corners=[self.grid(p) for p in product(*[(v[0],v[-1]) for v in self.planes])]
            lo=[F.floor(min(p[k] for p in corners))-1 for k in range(3)]
            hi=[F.floor(max(p[k] for p in corners))+1 for k in range(3)]
            self.tiles=[]; self.patches=[]; self.storage=[]; self.samples=0
            self.layout=layout
            def subdivide(level,idx):
                # Uniform coarse, uniform fine, or deterministic 2:1/4:1 mixed hierarchy.
                refine=(layout=='fine' and level==0) or (layout=='mixed' and level==0 and sum(idx)%3!=0) or (layout=='mixed' and level==1 and sum(idx)%4==0)
                if refine:
                    for b in product((0,1),repeat=3):subdivide(level+1,tuple(2*a+c for a,c in zip(idx,b)))
                else:self.tiles.append((level,idx))
            for idx in product(*(range(a,b+1) for a,b in zip(lo,hi))):subdivide(0,idx)
            assert len(set(self.tiles))==len(self.tiles)
            for level,idx in self.tiles:
                self.extract_cube(level,idx)
            self.minidx=[min((p[5][k] for p in self.patches),default=0) for k in range(3)]
            self.maxidx=[max((p[5][k] for p in self.patches),default=0) for k in range(3)]
        def to_world(self,p):
            return tuple(self.origin[a]+self.step*sum(self.R[a][k]*p[k] for k in range(3)) for a in range(3))
        def adjacent(self,a,x,side):
            ps=self.planes[a];j=bisect_left(ps,x) if side<0 else bisect_right(ps,x)
            if side<0 and j>0:return (x+ps[j-1])/2
            if side>0 and j<len(ps):return (x+ps[j])/2
            return x+side
        def extract_cube(self,level,idx):
            edge=Q(1,2**level)
            corners=[self.to_world(tuple(edge*(i+b) for i,b in zip(idx,bits))) for bits in product((0,1),repeat=3)]
            lo=[min(p[a] for p in corners) for a in range(3)];hi=[max(p[a] for p in corners) for a in range(3)]
            local=[sorted({lo[a],hi[a]}|{x for x in self.planes[a] if lo[a]<x<hi[a]}) for a in range(3)]
            for a in range(3):
                b,c=[j for j in range(3) if j!=a]
                for x in (x for x in self.planes[a] if lo[a]<=x<=hi[a]):
                    # Surface exactly on cube boundary belongs to one half-open cube,
                    # even when the occupied side is in the other cube.
                    mid=[(u+v)/2 for u,v in zip(lo,hi)];mid[a]=x
                    if tuple(F.floor(t/edge) for t in self.grid(mid))!=idx:continue
                    for j,k in product(range(len(local[b])-1),range(len(local[c])-1)):
                        l=list(lo);h=list(hi);l[a]=h[a]=x;l[b],h[b]=local[b][j:j+2];l[c],h[c]=local[c][k:k+2]
                        p=[(u+v)/2 for u,v in zip(l,h)]
                        left=p.copy();right=p.copy();left[a]=self.adjacent(a,x,-1);right[a]=self.adjacent(a,x,1)
                        A=self.evaluate(self.graph,left);B=self.evaluate(self.graph,right);self.samples+=2
                        if bool(A)==bool(B):continue
                        self.patches.append((a,x,1 if A else -1,tuple(l),tuple(h),tuple(F.floor(t) for t in self.grid(p))))
                        self.storage.append((level,idx))
        def certificate(self,t,p,incident):
            # Independently derive material from actual open sectors, not the global
            # labelled-cell table. Retain canonical C2 identity and address rules.
            sup={}
            for k,x,side,*_ in incident:sup.setdefault((k,x),set()).add(side)
            support=[[[k,str(x)],sorted(s)] for (k,x),s in sorted(sup.items())]
            ws=[]
            for l in self.leaves:
                if all(a<=x<=b for a,x,b in zip(l['lo'],p,l['hi'])):
                    for k in range(3):
                        for s,x in ((-1,l['lo'][k]),(1,l['hi'][k])):
                            if p[k]==x:ws.append((*l['id'],k,x,s))
            active=sorted(w for w in ws if (w[6],w[7]) in sup)
            def wire(w):return [*w[:3],list(w[3]),list(w[4]),w[5],[w[6],str(w[7])],w[8]]
            choices=[[self.adjacent(a,x,-1),self.adjacent(a,x,1)] if x in self.planes[a] else [x] for a,x in enumerate(p)]
            owners={min(c,key=F.rank) for u in product(*choices) if (c:=self.evaluate(self.graph,u))}
            sig=[F.sha(F.canonical(self.scene)),self.scene['mode'],support,list(map(wire,active))];key=[sig,list(map(str,p))]
            addr=[[self.ns,'1',lev,[str(F.floor(x*2**lev)) for x in self.grid(p)]] for lev in range(3)]
            return dict(t=str(t),point=list(map(str,p)),support=support,zeroWitnessSet=list(map(wire,sorted(ws))),boundaryPrimitiveId=list(map(wire,active)),owners=[list(w) for w in sorted(owners)],globalHitKey=key,addresses=addr,boundaryFragmentId=[[key,a] for a in addr])

    def area(p):
        a=p[0];l,h=p[3:5];b,c=[j for j in range(3) if j!=a]
        return (h[b]-l[b])*(h[c]-l[c])
    def overlap(p,q):
        if p[:3]!=q[:3]:return Q(0)
        a=p[0];l,h=p[3:5];L,H=q[3:5];b,c=[j for j in range(3) if j!=a]
        return max(Q(0),min(h[b],H[b])-max(l[b],L[b]))*max(Q(0),min(h[c],H[c])-max(l[c],L[c]))
    def cover(ref,got):
        A=defaultdict(list);B=defaultdict(list)
        for p in ref:A[p[:3]].append(p)
        for p in got:B[p[:3]].append(p)
        # Exact oriented area equality in both directions and no duplicate area.
        missing=excess=duplicate=Q(0)
        for key in A.keys()|B.keys():
            aa=A[key];bb=B[key]
            missing+=sum(max(Q(0),area(p)-sum(overlap(p,q) for q in bb)) for p in aa)
            excess+=sum(max(Q(0),area(q)-sum(overlap(p,q) for p in aa)) for q in bb)
            duplicate+=sum(overlap(p,q) for p,q in combinations(bb,2))
        return [str(v) for v in (missing,excess,duplicate)]
    def wire_patch(p,storage):
        return [p[0],str(p[1]),p[2],list(map(str,p[3])),list(map(str,p[4])),list(p[5]),[storage[0],list(storage[1])]]
    def run(root,manifest_hash,ref_hash):
        root=pathlib.Path(root);mraw=(root/'manifest.json').read_bytes();rraw=(root/'reference.json').read_bytes()
        assert F.sha(mraw)==manifest_hash and F.sha(rraw)==ref_hash
        m=json.loads(mraw);ref=json.loads(rraw);ids=replay_inputs(m['rows'],ref)
        F.PACKAGES.clear()
        for name,desc in m['packages'].items():
            b=(root/desc['file']).read_bytes();assert F.sha(b)==desc['raw_sha256'];F.PACKAGES[name]=json.loads(b)
        cache={};stats={};results=[]
        for row,r in zip(m['rows'],ref,strict=True):
            assert row['id']==r['id'];name=row['scene'];s=m['scenes'][name]
            if name not in cache:
                specs=[(s['expr'],'world')] if s['mode']=='world' else [(i['id'],i['id']) for i in s['instances']]
                cache[name]={};stats[name]={}
                for layout in ('coarse','fine','mixed'):
                    cache[name][layout]=[];stats[name][layout]=[]
                    for e,ns in specs:
                        c=Local(s,F.PACKAGES,e,ns,layout);g=F.Extract(s,F.PACKAGES,e,ns)
                        coverage=cover(g.patches,c.patches)
                        cache[name][layout].append(c)
                        stats[name][layout].append({'namespace':ns,'cells':len(c.tiles),'levels':{str(l):sum(k==l for k,_ in c.tiles) for l in range(3)},'samples':c.samples,'patches':len(c.patches),'coverage':coverage,'patch_records':[wire_patch(p,k) for p,k in zip(c.patches,c.storage)]})
            expected=F.projection(r['reference']);variants=[]
            for layout,cs in cache[name].items():
                for reverse in (False,True):
                    rr=[c.trace(row['ray'],4,reverse) for c in (reversed(cs) if reverse else cs)]
                    hs=[q['hit'] for q in rr if q['status']=='HIT'];st='UNSUPPORTED_RAY_ON_SURFACE' if any(q['status']=='UNSUPPORTED_RAY_ON_SURFACE' for q in rr) else 'HIT' if hs else 'MISS'
                    hit=min(hs,key=lambda h:(Q(h['t']),*min(map(F.rank,h['owners'])))) if st=='HIT' else None
                    variants.append({'layout':layout,'reverse':reverse,'result':{'status':st,'hit':hit}})
            results.append({'id':row['id'],'expected':expected,'variants':variants,'pass':all(v['result']==expected for v in variants)})
        replay_outputs(results,ids,ref,'local')
        return {'stats':stats,'rows':results}

    # B2b.5: explicitly bounded TileCell -> MapBlock -> world query composition.
    def c02_run(root, mh, rh, output):
        root=pathlib.Path(root);output=pathlib.Path(output)
        if output.exists():raise SystemExit('output already exists')
        mraw=(root/'manifest.json').read_bytes();rraw=(root/'reference.json').read_bytes()
        if F.sha(mraw)!=mh or F.sha(rraw)!=rh:raise SystemExit('input identity mismatch')
        m=json.loads(mraw);refs=json.loads(rraw)
        if m['schema']!='r0b-c02/1':raise ValueError('C02_MANIFEST')
        ids=replay_inputs(m['rows'],refs)
        F.PACKAGES.clear()
        for name,desc in m['packages'].items():
            b=(root/desc['file']).read_bytes()
            if F.sha(b)!=desc['raw_sha256']:raise ValueError('PACKAGE_IDENTITY')
            F.PACKAGES[name]=json.loads(b)
        tiles=m['tiles'];scene=m['scenes']['cavity'];snapshot=F.sha(F.canonical(scene));N=m['map_block_edge_tiles']
        if N!=10 or m['source_tile_voxels']!=[16,16,24] or scene['mode']!='world':raise ValueError('C02_DOMAIN')
        roots={tuple(t['root']) for t in tiles}
        if roots!={(x,y,0) for x in (-1,0) for y in (0,1)} or len(tiles)!=4:raise ValueError('C02_TILE_COVER')
        for t in tiles:
            if t['root']!=t['index'] or t['block']!=[t['index'][0]//N,t['index'][1]//N]:raise ValueError('C02_BLOCK_ADDRESS')
        class TileLocal(Local):
            def __init__(self,tile,layout):
                self.scene=scene;self.ns='world';self.instances={i['id']:i for i in scene['instances']};self.leaves=[]
                self.graph=self.compile(scene['expr']);self.planes=[sorted({b[k] for l in self.leaves for b in (l['lo'],l['hi'])}) for k in range(3)]
                # Explicit cover proof for this admitted fixture, not a general clipping contract.
                if any(not (a<ps[0]<=ps[-1]<b) for ps,a,b in zip(self.planes,(-1,0,0),(1,2,1))):raise ValueError('C02_COVER_INCOMPLETE')
                self.step=Q(1);self.origin=[Q(0)]*3;self.R=[[1,0,0],[0,1,0],[0,0,1]]
                self.tiles=[];self.patches=[];self.storage=[];self.samples=0;self.layout=layout;self.tile=tile
                def subdivide(level,idx):
                    refine=(layout=='fine' and level==0) or (layout=='mixed' and level==0 and sum(idx)%3!=0) or (layout=='mixed' and level==1 and sum(idx)%4==0)
                    if refine:
                        for bits in product((0,1),repeat=3):subdivide(level+1,tuple(2*a+b for a,b in zip(idx,bits)))
                    else:self.tiles.append((level,idx))
                subdivide(0,tuple(tile['root']))
                for level,idx in self.tiles:self.extract_cube(level,idx)
            def buckets(self,n):
                out=[[] for _ in range(n**3)]
                for k,p in enumerate(self.patches):
                    mid=[(a+b)/2 for a,b in zip(p[3],p[4])]
                    ix=[F.floor((a-b)*n) for a,b in zip(mid,self.tile['root'])]
                    if any(not 0<=a<n for a in ix):raise ValueError('C02_PATCH_OWNERSHIP')
                    out[(ix[0]*n+ix[1])*n+ix[2]].append(k)
                return out
            def replies(self,ray,groups):
                o=list(map(Q,ray['o']));d=list(map(Q,ray['d']));near,far=map(Q,(ray['near'],ray['far']))
                xs={k:v for k,p in enumerate(self.patches) if (v:=self.cross(p,o,d,near,far)) is not None}
                result=[]
                for n,buckets in groups.items():
                    for rev in (False,True):
                        hits=[(xs[k],self.patches[k]) for g in (reversed(buckets) if rev else buckets) for k in (reversed(g) if rev else g) if k in xs]
                        if any(a<b for (a,b),p in hits):r={'status':'UNSUPPORTED_RAY_ON_SURFACE','hit':None}
                        elif not hits:r={'status':'MISS','hit':None}
                        else:
                            t=min(a for (a,b),p in hits);p=[a+t*b for a,b in zip(o,d)]
                            r={'status':'HIT','hit':self.certificate(t,p,[patch for (a,b),patch in hits if a==t])}
                        result.append({'groups':n**3,'reverse':rev,'result':r})
                return result
        def witness_key(w):return (*w[:3],tuple(w[3]),tuple(w[4]),w[5],w[6][0],Q(w[6][1]),w[7])
        # The reducer consumes only serialized replies, never graph, primitives or scalar fields.
        def merge(replies):
            if any(r['status']=='UNSUPPORTED_RAY_ON_SURFACE' for r in replies):return {'status':'UNSUPPORTED_RAY_ON_SURFACE','hit':None}
            hits=[r['hit'] for r in replies if r['status']=='HIT']
            if not hits:return {'status':'MISS','hit':None}
            t=min(Q(h['t']) for h in hits);hits=[h for h in hits if Q(h['t'])==t]
            point=hits[0]['point'];addresses=hits[0]['addresses'];sup={};ws={};owners=set()
            for h in hits:
                if h['point']!=point or h['addresses']!=addresses:raise ValueError('C02_HIT_IDENTITY')
                for (a,x),sides in h['support']:sup.setdefault((a,Q(x)),set()).update(sides)
                for w in h['zeroWitnessSet']:ws[witness_key(w)]=w
                owners.update(tuple(w) for w in h['owners'])
            support=[[[a,str(x)],sorted(s)] for (a,x),s in sorted(sup.items())]
            witnesses=[ws[k] for k in sorted(ws)];active=[w for w in witnesses if (w[6][0],Q(w[6][1])) in sup]
            key=[[snapshot,'world',support,active],point]
            return {'status':'HIT','hit':dict(t=str(t),point=point,support=support,zeroWitnessSet=witnesses,boundaryPrimitiveId=active,owners=[list(w) for w in sorted(owners)],globalHitKey=key,addresses=addresses,boundaryFragmentId=[[key,a] for a in addresses])}
        output.mkdir();stats={'cavity':{}};results=[{'id':r['id'],'expected':F.projection(v['reference']),'variants':[]} for r,v in zip(m['rows'],refs,strict=True)]
        ledger=[]
        for layout in ('coarse','fine','mixed'):
            paths=[];records=[];tiles_stats=[]
            for tile in tiles:
                c=TileLocal(tile,layout);groups={n:c.buckets(n) for n in (1,2,4)}
                payload={'tile':tile,'layout':layout,'snapshot':snapshot,'rows':[{'id':r['id'],'variants':c.replies(r['ray'],groups)} for r in m['rows']]}
                b=F.canonical(payload);path=output/(layout+'_'+tile['id'].replace(':','_')+'.json');path.write_bytes(b);paths.append((path,F.sha(b)))
                rr=[wire_patch(p,k) for p,k in zip(c.patches,c.storage)];records.extend(rr)
                tiles_stats.append({'tile':tile,'cells':len(c.tiles),'levels':{str(l):sum(k==l for k,_ in c.tiles) for l in range(3)},'patches':len(rr),'nonempty_groups':[sum(bool(g) for g in groups[n]) for n in (1,2,4)]})
            # Read back actual bytes; block files are independently persisted before world reduction.
            loaded=[]
            for path,digest in paths:
                b=path.read_bytes()
                if F.sha(b)!=digest:raise ValueError('C02_TILE_PAYLOAD_IDENTITY')
                loaded.append(json.loads(b))
            blocks=[]
            for block in sorted({tuple(t['block']) for t in tiles}):
                children=[p for p in loaded if tuple(p['tile']['block'])==block]
                block_rows=[]
                for i,row in enumerate(m['rows']):
                    variants=[]
                    for j in range(6):
                        ch=list(reversed(children)) if j%2 else children
                        variants.append(merge([p['rows'][i]['variants'][j]['result'] for p in ch]))
                    block_rows.append({'id':row['id'],'variants':variants})
                payload={'block':list(block),'layout':layout,'snapshot':snapshot,'rows':block_rows};b=F.canonical(payload);path=output/(layout+'_block_'+'_'.join(map(str,block))+'.json');path.write_bytes(b);blocks.append((path,F.sha(b)))
            readblocks=[]
            for path,digest in blocks:
                b=path.read_bytes()
                if F.sha(b)!=digest:raise ValueError('C02_BLOCK_PAYLOAD_IDENTITY')
                readblocks.append(json.loads(b))
            for i,r in enumerate(results):
                for j in range(6):
                    bb=list(reversed(readblocks)) if j%2 else readblocks
                    r['variants'].append({'layout':layout,'groups':(1,8,64)[j//2],'reverse':bool(j%2),'result':merge([p['rows'][i]['variants'][j] for p in bb])})
            stats['cavity'][layout]=[{'namespace':'world','patch_records':records,'tiles':tiles_stats}]
            ledger.extend({'file':p.name,'sha256':d} for p,d in paths+blocks)
        for r in results:r['pass']=all(v['result']==r['expected'] for v in r['variants'])
        replay_outputs(results,ids,refs,'c02')
        report={'stats':stats,'rows':results,'payloads':ledger};b=F.canonical(report);(output/'report.json').write_bytes(b)
        bad=[r['id'] for r in results if not r['pass']];print(json.dumps({'rows':len(results),'comparisons':sum(len(r['variants']) for r in results),'failed':bad,'sha256':F.sha(b),'payloads':len(ledger)}))
        return int(bool(bad))

    if len(argv)==5 and argv[0]=='c02':return c02_run(*argv[1:])
    if len(argv)!=5 or argv[0] not in ('global','local'):
        raise SystemExit('usage: python oracle.py {global|local} <inputs> <manifest-sha> <reference-sha> <output>')
    mode,root,mhash,rhash,output=argv
    root=pathlib.Path(root);output=pathlib.Path(output)
    if output.exists(): raise SystemExit('output already exists')
    if sha((root/'manifest.json').read_bytes())!=mhash or sha((root/'reference.json').read_bytes())!=rhash:
        raise SystemExit('input identity mismatch')
    if mode=='global':
        global_main(root,output)
        report=json.loads(output.read_bytes())
        return int(not report['rows'] or not all(r['pass'] for r in report['rows']))
    report=run(root,mhash,rhash);data=F.canonical(report);output.write_bytes(data)
    bad=[(s,l,x['namespace'],x['coverage']) for s,ls in report['stats'].items() for l,xs in ls.items() for x in xs if x['coverage']!=['0','0','0']]
    failed=[x['id'] for x in report['rows'] if not x['pass']]
    print(json.dumps({'rows':len(report['rows']),'pass':len(report['rows'])-len(failed),'failed':failed,'sha256':F.sha(data),'coverage_fail':bad}))
    return int(bool(failed or bad))


# B2c.3: bounded serialized-package C1 runner. Intentionally separate from the
# planar fragment path; single contribution / one placed instance only.
def b2c_algebraic_cli(argv,c2=False,multi=False,fragment=False):
    """B2c.1 bounded exact univariate root kernel; no field or renderer."""
    from fractions import Fraction
    from math import gcd,isqrt
    import operator,re
    from functools import cmp_to_key
    from dataclasses import dataclass
    import sys
    active_query={'row':None,'scene':None,'stage':None}
    class Budget(Exception):
        def __init__(self,witness):
            super().__init__('UNSUPPORTED_CERTIFICATE_BUDGET');self.witness=witness

    def integer_limit(n,d=1,operation='integer'):
        nb=n.bit_length();db=d.bit_length()
        if max(nb,db)>16384:
            raise Budget(dict(limit='integer_bits',maximum=16384,numerator_bits=nb,denominator_bits=db,
                              numerator_hex=hex(n),denominator_hex=hex(d),operation=operation))

    class Z(int):
        """Guard each exact integer result before it can feed another operation."""
        def __new__(cls,v=0,operation='integer'):
            v=int(v);integer_limit(v,operation=operation);return int.__new__(cls,v)
        def binary(a,b,op,reverse=False):
            if not isinstance(b,int):return NotImplemented
            integer_limit(b,operation='integer_operand')
            x,y=int(a),int(b)
            if reverse:x,y=y,x
            return Z(op(x,y),op.__name__)
        def __add__(a,b):return a.binary(b,operator.add)
        def __radd__(a,b):return a.binary(b,operator.add,True)
        def __sub__(a,b):return a.binary(b,operator.sub)
        def __rsub__(a,b):return a.binary(b,operator.sub,True)
        def __mul__(a,b):return a.binary(b,operator.mul)
        def __rmul__(a,b):return a.binary(b,operator.mul,True)
        def __floordiv__(a,b):return a.binary(b,operator.floordiv)
        def __rfloordiv__(a,b):return a.binary(b,operator.floordiv,True)
        def __neg__(a):return Z(-int(a),'neg')
        def __abs__(a):return Z(abs(int(a)),'abs')
        def __pow__(a,b,mod=None):
            if not isinstance(b,int):return NotImplemented
            if mod is not None:
                # Modular hash arithmetic; bounded residue, not a certificate value.
                return Z(pow(int(a),int(b),int(mod)),'modular_pow')
            if b<0:raise ValueError('NEGATIVE_INTEGER_POWER')
            out=Z(1);v=a
            while b:
                if b&1:out=out*v
                b>>=1
                if b:v=v*v
            return out

    def parse_integer(s):
        s=s.replace('_','');negative=s.startswith('-');s=s.lstrip('+-');v=Z(0)
        for i in range(0,len(s),9):
            part=s[i:i+9];v=v*10**len(part)+int(part)
        return -v if negative else v

    rational_pattern=re.compile(r'\s*(?P<sign>[-+]?)(?=\d|\.\d)(?P<num>\d*|\d+(?:_\d+)*)(?:(?:\s*/\s*(?P<denom>\d+(?:_\d+)*))?|(?:\.(?P<decimal>\d*|\d+(?:_\d+)*))?(?:[eE](?P<exp>[-+]?\d+(?:_\d+)*))?)\s*')
    # The largest admitted integer needs 4933 decimal digits. Do not silently
    # turn a valid certificate into an interpreter's decimal conversion error.
    if sys.get_int_max_str_digits() and sys.get_int_max_str_digits()<5000:
        sys.set_int_max_str_digits(5000)

    class Q(Fraction):
        """Bounded rational kernel; explicit cancellation, no unchecked Fraction operators."""
        def __new__(cls,n=0,d=None):
            if d is None:
                if isinstance(n,cls):return n
                if isinstance(n,str):
                    m=rational_pattern.fullmatch(n)
                    if m is None:raise ValueError('INVALID_RATIONAL')
                    n=parse_integer(m['num'] or '0');d=Z(1)
                    if m['denom']:d=parse_integer(m['denom'])
                    else:
                        if m['decimal']:
                            digits=m['decimal'].replace('_','');scale=Z(10)**len(digits)
                            n=n*scale+parse_integer(digits);d=d*scale
                        if m['exp']:
                            e=parse_integer(m['exp'])
                            if e>=0:n=n*Z(10)**e
                            else:d=d*Z(10)**(-e)
                    if m['sign']=='-':n=-n
                elif isinstance(n,(int,Fraction)):n,d=n.numerator,n.denominator
                elif isinstance(n,float):n,d=n.as_integer_ratio()
                else:raise TypeError('INVALID_RATIONAL')
            elif not isinstance(n,int) or not isinstance(d,int):raise TypeError('INVALID_RATIONAL_PAIR')
            n,d=Z(n),Z(d)
            if not d:raise ZeroDivisionError('INVALID_RATIONAL_DENOMINATOR')
            g=gcd(n,d);g=-g if d<0 else g
            # Fraction constructor only performs gcd and division of these bounded ints.
            q=super().__new__(cls,int(n//g),int(d//g))
            q._numerator=Z(q._numerator);q._denominator=Z(q._denominator);return q
        def pair(a,b):
            if not isinstance(b,(int,Fraction)):return NotImplemented
            return Q(b)
        def add(a,b,sign=1):
            b=a.pair(b)
            if b is NotImplemented:return NotImplemented
            g=gcd(a.denominator,b.denominator)
            u,v=a.denominator//g,b.denominator//g
            t=a.numerator*v+sign*b.numerator*u;g2=gcd(t,g)
            return Q(t//g2,u*(b.denominator//g2))
        def __add__(a,b):return a.add(b)
        def __radd__(a,b):return a.add(b)
        def __sub__(a,b):return a.add(b,-1)
        def __rsub__(a,b):
            b=a.pair(b);return NotImplemented if b is NotImplemented else b.add(a,-1)
        def __mul__(a,b):
            b=a.pair(b)
            if b is NotImplemented:return NotImplemented
            g1=gcd(a.numerator,b.denominator);g2=gcd(b.numerator,a.denominator)
            return Q((a.numerator//g1)*(b.numerator//g2),(a.denominator//g2)*(b.denominator//g1))
        def __rmul__(a,b):return a*b
        def __truediv__(a,b):
            b=a.pair(b)
            if b is NotImplemented:return NotImplemented
            return a*Q(b.denominator,b.numerator)
        def __rtruediv__(a,b):
            b=a.pair(b);return NotImplemented if b is NotImplemented else b/a
        def __pow__(a,b):
            if not isinstance(b,int):return NotImplemented
            return Q(a.numerator**b,a.denominator**b) if b>=0 else Q(a.denominator**(-b),a.numerator**(-b))
        def __neg__(a):return Q(-a.numerator,a.denominator)
        def __pos__(a):return a
        def __abs__(a):return Q(abs(a.numerator),a.denominator)
        def _richcmp(a,b,op):
            b=a.pair(b)
            if b is NotImplemented:return NotImplemented
            # Cancel common denominator factor before exact cross-products.
            g=gcd(a.denominator,b.denominator)
            return op(a.numerator*(b.denominator//g),b.numerator*(a.denominator//g))

    def checked(*xs):
        for x in xs:
            x=Q(x);integer_limit(x.numerator,x.denominator,'rational_checkpoint')

    def refinement_budget(operation,steps):
        raise Budget(dict(limit='bisection_steps',maximum=4096,steps=steps,operation=operation))

    def budget_guard(fn):
        try:return fn()
        except Budget as e:
            print(json.dumps(dict(status='UNSUPPORTED_CERTIFICATE_BUDGET',query=active_query,
                                  witness=e.witness,manifest_sha256=argv[1]),sort_keys=True),file=sys.stderr)
            raise SystemExit(2) from None

    def primitive(a,b,c):
        checked(a,b,c)
        a,b,c=map(Q,(a,b,c));m=Z(1)
        for x in (a,b,c):m=(m//gcd(m,x.denominator))*x.denominator
        p=[Z(int(x*m)) for x in (a,b,c)];checked(*p)
        g=gcd(*p)
        if not g:return (0,0,0)
        p=[x//g for x in p]
        if next(x for x in p if x)<0:p=[-x for x in p]
        return tuple(p)

    @dataclass(frozen=True)
    class Root:
        q: Q|None=None
        p: tuple|None=None
        ordinal: int=0
        def __post_init__(self):
            if self.q is not None:object.__setattr__(self,'q',Q(self.q))
            if self.p is not None:object.__setattr__(self,'p',tuple(map(Z,self.p)))
        def key(self):
            return ['Q',str(self.q)] if self.q is not None else ['A',*self.p,self.ordinal]
        def bracket(self):
            if self.q is not None:return self.q,self.q
            a,b,c=self.p; vertex=Q(-b,2*a); bound=1+max(abs(Q(b,a)),abs(Q(c,a)))
            return (-bound,vertex) if self.ordinal==0 else (vertex,bound)
        def refine(self,lr):
            if self.q is not None:return lr
            a,b,c=self.p;l,r=lr;m=(l+r)/2;v=(a*m+b)*m+c;checked(m,v)
            assert v!=0
            if (v>0)==(self.ordinal==0):return m,r
            return l,m
        def affine(self,u,v):
            u,v=Q(u),Q(v);checked(u,v)
            if self.q is not None or not v:
                q=u+v*(self.q or 0);checked(q);return Root(q=q)
            a,b,c=self.p
            return Root(p=primitive(a,b*v-2*a*u,a*u*u-b*v*u+c*v*v),ordinal=self.ordinal if v>0 else 1-self.ordinal)

    def roots(a,b,c):
        a,b,c=primitive(a,b,c)
        if not a:
            return None if not b and not c else [] if not b else [Root(q=Q(-c,b))]
        d=b*b-4*a*c;checked(d)
        if d<0:return []
        s=Z(isqrt(d))
        if s*s==d:return [Root(q=x) for x in sorted({Q(-b-s,2*a),Q(-b+s,2*a)})]
        return [Root(p=(a,b,c),ordinal=i) for i in (0,1)]

    def compare(x,y):
        if x==y:return 0
        a=x.bracket();b=y.bracket()
        for _ in range(4097):
            if a[1]<=b[0]:return -1
            if b[1]<=a[0]:return 1
            if _==4096:break
            a=x.refine(a);b=y.refine(b)
        refinement_budget('compare',4096)

    def sign_at(coeff,root):
        a,b,c=map(Q,coeff)
        if root.q is not None:
            z=(a*root.q+b)*root.q+c;checked(z);return (z>0)-(z<0)
        A,B,C=root.p
        u=c-a*C/A;v=b-a*B/A;checked(u,v)
        return compare(root.affine(u,v),Root(q=Q(0)))

    def between(x,y):
        assert compare(x,y)<0
        a=x.bracket();b=y.bracket()
        for _ in range(4097):
            if a[1]<b[0]:return (a[1]+b[0])/2
            if _==4096:break
            a=x.refine(a);b=y.refine(b)
        refinement_budget('between',4096)

    from itertools import product,combinations,permutations
    import hashlib,json,pathlib
    def algebraic_trace(row,cell=False):
        o=tuple(map(Q,row['o']));d=tuple(map(Q,row['d']));near=Q(row['near']);far=Q(row['far']);require(any(d) and 0<=near<=far<=256 and (cell or near<far),'RAY_CLIP')
        groups={};witness=[]
        def add(key,p,grad):
            if key in groups:assert groups[key]==(p,grad)
            else:groups[key]=(p,grad)
            return key
        def compile(n,path=(),polarity=1):
            op=n[0]
            if op=='sphere':
                c=tuple(map(Q,n[1]));r=Q(n[2]);v=tuple(x-y for x,y in zip(o,c));key=('sphere',*c,r*r)
                add(key,(sum(x*x for x in d),2*sum(x*y for x,y in zip(v,d)),sum(x*x for x in v)-r*r),tuple((2*x,2*y) for x,y in zip(v,d)))
                witness.append((path,polarity,key));return ('leaf',((key,-1),))
            if op=='box':
                c=tuple(map(Q,n[1]));h=tuple(map(Q,n[2]));fs=[]
                for i in range(3):
                    for side in (-1,1):
                        bound=c[i]+side*h[i];key=('plane',i,bound)
                        add(key,(0,d[i],o[i]-bound),tuple((Q(int(j==i)),Q(0)) for j in range(3)))
                        fs.append((key,-side));witness.append((path,polarity,key))
                return ('leaf',tuple(fs))
            assert op in ('union','intersection','subtract')
            return (op,compile(n[1],path+('left',),polarity),compile(n[2],path+('right',),-polarity if op=='subtract' else polarity))
        expr=compile(row['shape']);groups=dict(sorted(groups.items()))
        def inside(n,s):
            if n[0]=='leaf':return all(s[k]==v for k,v in n[1])
            a,b=inside(n[1],s),inside(n[2],s)
            return a or b if n[0]=='union' else a and b if n[0]=='intersection' else a and not b
        def cert(t):
            signs={k:sign_at(p,t) for k,(p,g) in groups.items()};zero=[k for k,s in signs.items() if not s]
            # Q(alpha) element pairs (constant, coefficient). Exact reduction after every product.
            def mul(x,y):
                a,b=x;c,e=y
                if t.q is not None:return ((a+b*t.q)*(c+e*t.q),Q(0))
                A,B,C=t.p;z=b*e;return (a*c-z*C/A,a*e+b*c-z*B/A)
            def nonzero(x):return bool(x[0]+x[1]*t.q) if t.q is not None else any(x)
            def det(rows,cols):
                v=[Q(0),Q(0)]
                for perm in permutations(range(len(cols))):
                    sign=(-1)**sum(perm[i]>perm[j] for i in range(len(perm)) for j in range(i+1,len(perm)));p=(Q(1),Q(0))
                    for i,j in enumerate(perm):p=mul(p,rows[i][cols[j]])
                    v[0]+=sign*p[0];v[1]+=sign*p[1]
                return v
            grad=[groups[k][1] for k in zero];minor=None
            rank=0
            for n in range(min(3,len(zero)),0,-1):
                for rr in combinations(range(len(zero)),n):
                    for cc in combinations(range(3),n):
                        v=det([grad[i] for i in rr],cc);checked(*v)
                        if nonzero(v):minor=[rr,cc,list(map(str,v))];rank=n;break
                    if minor:break
                if minor:break
            base={'t':t.key(),'point':[t.affine(a,b).key() for a,b in zip(o,d)],'zero':[list(map(str,k)) for k in zero],'rank':rank,'minor':minor,'signs':[[list(map(str,k)),v] for k,v in signs.items()],'gradient':[[list(map(str,v)) for v in g] for g in grad]}
            if rank!=len(zero):return dict(base,status='UNSUPPORTED_SINGULAR_BOUNDARY')
            table={}
            for v in product((-1,1),repeat=len(zero)):
                table[v]=inside(expr,signs|dict(zip(zero,v)))
            active=[]
            for i,k in enumerate(zero):
                if any(table[v]!=table[v[:i]+(-v[i],)+v[i+1:]] for v in table):active.append(k)
            return dict(base,status='BOUNDARY' if len(set(table.values()))==2 else 'INTERIOR' if next(iter(table.values())) else 'EXTERIOR',support=[list(map(str,k)) for k in active],sectors=[[v,n] for v,n in table.items()])
        events={Root(q=near),Root(q=far)};allpoly=[]
        for k,(p,g) in groups.items():
            rr=roots(*p);allpoly.append({'group':list(map(str,k)),'poly':list(map(str,p)),'roots':None if rr is None else [x.key() for x in rr]})
            for t in rr or []:
                if compare(Root(q=near),t)<=0 and compare(t,Root(q=far))<=0:events.add(t)
        order=sorted(events,key=cmp_to_key(compare));points=[cert(t) for t in order if compare(t,Root(q=Q(0)))>0]
        intervals=[]
        for x,y in zip(order,order[1:]):
            t=between(x,y);q=cert(Root(q=t));intervals.append(dict(lo=x.key(),hi=y.key(),**q))
        singular=next((x for x in points+intervals if x['status']=='UNSUPPORTED_SINGULAR_BOUNDARY'),None)
        interval=next((x for x in intervals if x['status']=='BOUNDARY'),None)
        hit=next((x for x in points if x['status']=='BOUNDARY'),None)
        status='UNSUPPORTED_SINGULAR_BOUNDARY' if singular else 'UNSUPPORTED_RAY_ON_SURFACE' if interval else 'HIT' if hit else 'MISS'
        result=dict(name=row['name'],status=status,polynomials=allpoly,points=points,intervals=intervals,hit=hit if status=='HIT' else None)
        return result

    def require(cond,msg):
        if not cond:raise ValueError(msg)
    def admit_ray(r):
        # Validate the original query before cell clipping. Degenerate internal
        # clips are legal, but an empty original ray interval is not.
        try:
            o,d=r['o'],r['d']
            if not (isinstance(o,list) and isinstance(d,list) and len(o)==len(d)==3):
                raise ValueError('UNSUPPORTED_RAY_DOMAIN')
            if any(isinstance(v,bool) for v in o+d+[r['near'],r['far']]):
                raise ValueError('UNSUPPORTED_RAY_DOMAIN')
            o,d=tuple(map(Q,o)),tuple(map(Q,d));near,far=map(Q,(r['near'],r['far']))
        except (KeyError,TypeError,ValueError,ZeroDivisionError,OverflowError):
            raise ValueError('UNSUPPORTED_RAY_DOMAIN') from None
        require(all(abs(v)<=64 for v in o+d) and any(d) and 0<=near<far<=256,'UNSUPPORTED_RAY_DOMAIN')
        checked(*o,*d,near,far)

    def admit_scene(scene):
        mode=scene['mode'];require(mode in ('world','opaque'),'SCENE_MODE');ins=scene['instances']
        require(isinstance(ins,list) and 0<len(ins)<=8,'INSTANCE_LIMIT')
        require(all(isinstance(i['id'],str) and i['id'] and i['id'].isascii() for i in ins),'INSTANCE_ID')
        require(len({i['id'] for i in ins})==len(ins),'INSTANCE_LIMIT')
        if mode=='opaque':require(scene['expr'] is None,'SCENE_EXPRESSION')
        return mode,ins

    def admit_owner(c):
        require(type(c['priority'])==int and abs(c['priority'])<=2**53-1 and isinstance(c['id'],str) and c['id'] and c['id'].isascii() and isinstance(c['material'],str),'OWNER_FORMAT')

    def number(x):
        require(isinstance(x,(int,float)) and not isinstance(x,bool),'UNSUPPORTED_NUMERIC')
        v=Q(x);require(abs(v)<=64 and v.denominator&(v.denominator-1)==0,'UNSUPPORTED_DOMAIN');return v

    def shape_from_bytes(package,scene):
        require(package.get('format')=='fgm-package/1' and package.get('interpreter')=='fgm-0/1','UNSUPPORTED_PACKAGE')
        mode,ins=admit_scene(scene);require(mode=='world' and len(ins)==1,'UNSUPPORTED_SCENE_SCOPE')
        i=scene['instances'][0];require(scene.get('expr')==i['id'],'UNSUPPORTED_SCENE_SCOPE')
        cs=package['model']['contributions'];require(len(cs)==1,'UNSUPPORTED_CONTRIBUTION_SCOPE')
        c=cs[0];admit_owner(c);f=c['field'];require(f['op']=='program' and f['program']['version']=='fgm-0','UNSUPPORTED_FIELD')
        arr=f['program']['nodes'];nodes={n['id']:n for n in arr};require(len(nodes)==len(arr),'DUPLICATE_NODE')
        R=i['rotation'];require(len(R)==3 and all(len(r)==3 and all(type(v)==int and v in (-1,0,1) for v in r) and sum(abs(v) for v in r)==1 for r in R) and all(sum(abs(R[a][b]) for a in range(3))==1 for b in range(3)),'UNSUPPORTED_TRANSFORM')
        det=sum((-1)**sum(p[a]>p[b] for a in range(3) for b in range(a+1,3))*R[0][p[0]]*R[1][p[1]]*R[2][p[2]] for p in permutations(range(3)))
        require(det==1,'UNSUPPORTED_TRANSFORM');s=number(i['scale']);require(s in [Q(2)**e for e in range(-4,5)],'UNSUPPORTED_SCALE')
        t=tuple(map(number,i['translation']));require(len(t)==3 and all(abs(v)<=16 for v in t),'UNSUPPORTED_TRANSLATION')
        occurrences=[]
        def val(k,typ):
            n=nodes[k];require(n['type']==typ and n['op'] in ('constant','parameter'),'UNSUPPORTED_PARAMETER')
            v=n['value'] if n['op']=='constant' else f['parameters'][k]
            if typ=='vec3':require(isinstance(v,list) and len(v)==3,'UNSUPPORTED_VECTOR');return tuple(map(number,v))
            return number(v)
        def walk(k,off,path,pol,anc):
            require(k not in anc and len(anc)<16,'UNSUPPORTED_PROGRAM_DEPTH');n=nodes[k];op=n['op'];stack=anc|{k}
            if op in ('translate','material'):
                if op=='translate':off=tuple(a+b for a,b in zip(off,val(n['offset'],'vec3')))
                return walk(n['field'],off,path+['field'],pol,stack)
            if op in ('union','intersection','subtract'):
                return [op,walk(n['left'],off,path+['left'],pol,stack),walk(n['right'],off,path+['right'],-pol if op=='subtract' else pol,stack)]
            require(op in ('box','sphere'),'UNSUPPORTED_PRIMITIVE')
            center=[t[a]+s*sum(R[a][b]*off[b] for b in range(3)) for a in range(3)]
            if op=='sphere':
                h=val(n['radius'],'length');require(h>=Q(1,2**20),'UNSUPPORTED_RADIUS');size=s*h
                require(all(abs(v)+size<=64 for v in center),'UNSUPPORTED_DOMAIN')
            else:
                h=val(n['halfSize'],'vec3');require(all(v>=Q(1,2**20) for v in h),'UNSUPPORTED_BOX')
                # Independently derive extents from all transformed corners, not abs(R)*h.
                corners=[[t[a]+s*sum(R[a][b]*(off[b]+h[b]*v[b]) for b in range(3)) for a in range(3)] for v in product((-1,1),repeat=3)]
                require(all(abs(x)<=64 for p in corners for x in p),'UNSUPPORTED_DOMAIN')
                size=[(max(p[a] for p in corners)-min(p[a] for p in corners))/2 for a in range(3)]
            occurrences.append([i['id'],c['id'],k,path,[],pol]);require(len(occurrences)<=16,'OCCURRENCE_LIMIT')
            return [op,center,size]
        return walk(f['program']['root'],(Q(0),)*3,[],1,set()),occurrences

    def c2_certificate(hit,shape,occ,package,scene,pkg_hash,context=None):
        # Bounded C2 world mode: one package contribution and one instance.
        # C1 status/rank gate is inherited; no surface-fragment extraction here.
        if hit is None:return None
        def rk(k):return Root(q=Q(k[1])) if k[0]=='Q' else Root(p=tuple(k[1:4]),ordinal=k[4])
        def key(k):return list(map(str,k))
        signs={tuple(k):v for k,v in hit['signs']};zero=list(map(tuple,hit['zero']));support=list(map(tuple,hit['support']))
        leaves=[]
        def walk(n):
            if n[0] in ('box','sphere'):leaves.append(n)
            else:walk(n[1]);walk(n[2])
        walk(shape);require(len(leaves)==len(occ),'C2_OCCURRENCE_BINDING')
        witnesses=[]
        for leaf,identity in zip(leaves,occ,strict=True):
            if leaf[0]=='sphere':
                k=key(('sphere',*leaf[1],leaf[2]**2))
                if signs[tuple(k)]==0:witnesses.append([identity,k,0])
            else:
                terms=[(key(('plane',i,leaf[1][i]+side*leaf[2][i])),side) for i in range(3) for side in (-1,1)]
                if all(signs[tuple(k)]*side<=0 for k,side in terms):
                    witnesses.extend([identity,k,side] for k,side in terms if not signs[tuple(k)])
        def group_order(k):return (k[0],*(Q(v) for v in k[1:]))
        def witness_order(w):return (w[0][0],w[0][1],w[0][2],tuple(w[0][3]),tuple(w[0][4]),w[0][5],group_order(w[1]),w[2])
        witnesses.sort(key=witness_order);active=[w for w in witnesses if tuple(w[1]) in support]
        orientation=[];table={tuple(v):b for v,b in hit['sectors']}
        for i,k in enumerate(zero):
            sides=set()
            for v,inside in table.items():
                if v[i]!=-1:continue
                other=table[v[:i]+(1,)+v[i+1:]]
                if inside!=other:sides.add(1 if inside else -1)
            orientation.extend([list(k),s] for s in sorted(sides))
        require({tuple(k) for k,s in orientation}==set(support),'C2_SUPPORT')
        coincident=[list(k) for k in support if len({json.dumps(w[0]) for w in active if tuple(w[1])==k})>1]
        def approx(x):
            if x.q is not None:return float(x.q)
            a=x.bracket()
            for _ in range(4097):
                if a[1]-a[0]<=Q(1,2**60):return float((a[0]+a[1])/2)
                if _==4096:break
                a=x.refine(a)
            refinement_budget('normal_approximation',4096)
        normal={'kind':'NONUNIQUE_NORMAL'}
        if len(orientation)==1 and len(support)==1:
            k,side=orientation[0];p=list(map(rk,hit['point']))
            if k[0]=='plane':direction=[Root(q=Q(side*int(j==int(k[1])))) for j in range(3)];norm=Q(1)
            else:direction=[p[j].affine(-2*side*Q(k[j+1]),2*side) for j in range(3)];norm=4*Q(k[4])
            normal={'kind':'UNIQUE','direction':[v.key() for v in direction],'normSquared':str(norm),'approx':[approx(v)/float(norm)**.5 for v in direction]}
        if context is None:
            i=scene['instances'][0];c=package['model']['contributions'][0]
            owner=[i['id'],c['id'],c['material'],c['priority']]
            sector_owners=[[list(v),owner] for v,b in sorted(table.items()) if b]
            snapshot={'sceneSha256':sha(canon(scene)),'packageSha256':pkg_hash,'modelJsonSha256':sha(canon(package['model'])),'placementSha256':sha(canon(i))}
            mode='world';instance=None
        else:
            mode,snapshot,owners,instance=context;sector_owners=[]
            for v,inside in sorted(table.items()):
                retained=multi_retained(owners,signs|dict(zip(zero,v)))
                require(bool(retained)==inside,'C2_OWNER_SECTOR')
                if retained:sector_owners.append([list(v),list(min(retained,key=lambda x:(-x[3],x[0],x[1])))])
        require(bool(sector_owners),'C2_OWNER')
        winners=sorted({tuple(o) for _,o in sector_owners});object_ids=sorted({o[0] for o in winners})
        signature=[snapshot,mode,[list(k) for k in support],orientation,active]
        global_key=[signature,hit['point']]
        def exact_floor(r,level):
            v=r.affine(0,2**level);a,b=v.bracket();lo=a.numerator//a.denominator;hi=b.numerator//b.denominator+1
            while hi-lo>1:
                mid=(lo+hi)//2
                if compare(v,Root(q=Q(mid)))>=0:lo=mid
                else:hi=mid
            return lo
        addresses=[]
        for level in (0,1,2):
            point=list(map(rk,hit['point']))
            if instance is not None:
                R=instance['rotation'];T=instance['translation'];scale=Q(instance['scale'])
                point=[point[a].affine(-Q(R[a][j])*Q(T[a])/scale,Q(R[a][j])/scale) for j in range(3) for a in range(3) if R[a][j]]
            namespace='world' if instance is None else ['instance',instance['id']]
            addr=[namespace,snapshot,'1',level,[exact_floor(v,level) for v in point]]
            addresses.append({'address':addr,'boundaryFragmentId':[global_key,addr]})
        return {'zeroWitnessSet':witnesses,'supportSet':[list(k) for k in support],'boundaryPrimitiveId':active,'coincidentProvenance':coincident,'orientation':orientation,'normal':normal,'sectorOwners':sector_owners,'visibleMaterialContributorId':[list(o) for o in winners],'objectInstanceId':object_ids,'ownerStatus':'UNIQUE_OWNER' if len(winners)==1 else 'AMBIGUOUS_OWNER','surfaceSignature':signature,'globalHitKey':global_key,'fragments':addresses}

    # B2c.6: compose independently decoded contributions before C1 resolution.
    def multi_compile(pkgs,scene,expr):
        inst={i['id']:i for i in scene['instances']};counts={};occ=[]
        require(0<len(inst)<=8 and len(inst)==len(scene['instances']),'INSTANCE_LIMIT')
        def join(parts):
            v=parts[0]
            for x in parts[1:]:v=['union',v,x]
            return v
        def walk(e,sp=(),pol=1):
            require(len(sp)<16,'SCENE_DEPTH')
            if not isinstance(e,str):
                require(isinstance(e,list) and len(e)==3 and e[0] in ('union','intersection','subtract'),'SCENE_EXPRESSION')
                op,l,r=e;a,ao=walk(l,sp+('left',),pol);b,bo=walk(r,sp+('right',),-pol if op=='subtract' else pol)
                return [op,a,b],[op,ao,bo]
            i=inst[e];pkg=pkgs[i['package']];cs=pkg['model']['contributions']
            require(0<len(cs)<=8 and len({c['id'] for c in cs})==len(cs),'CONTRIBUTION_LIMIT')
            parts=[];owners=[]
            for c in sorted(cs,key=lambda c:c['id']):
                admit_owner(c)
                single=dict(pkg,model=dict(pkg['model'],contributions=[c]));shape,paths=shape_from_bytes(single,dict(mode='world',expr=e,instances=[i]))
                key=(e,c['id']);counts[key]=counts.get(key,0)+len(paths);require(counts[key]<=16,'OCCURRENCE_LIMIT')
                occ.extend([x[:4]+[list(sp),x[5]*pol] for x in paths]);parts.append(shape);owners.append(['owner',(e,c['id'],c['material'],c['priority']),shape])
            return join(parts),join(owners)
        shape,owners=walk(expr);return shape,occ,owners

    def multi_retained(n,signs):
        def inside(g):
            if g[0]=='sphere':return signs[tuple(map(str,('sphere',*g[1],g[2]**2)))]<0
            if g[0]=='box':return all(signs[tuple(map(str,('plane',j,g[1][j]+side*g[2][j])))]*side<0 for j in range(3) for side in (-1,1))
            a,b=inside(g[1]),inside(g[2]);return a or b if g[0]=='union' else a and b if g[0]=='intersection' else a and not b
        if n[0]=='owner':return {n[1]} if inside(n[2]) else set()
        a,b=multi_retained(n[1],signs),multi_retained(n[2],signs)
        return a|b if n[0]=='union' else a|b if n[0]=='intersection' and a and b else a if n[0]=='subtract' and not b else set()

    def multi_cli(m,pkgs):
        require(m['schema']=='r0b-f06-multi/1','MANIFEST_SCHEMA');scenes={}
        for k,scene in m['scenes'].items():
            active_query.update(row=None,scene=k,stage='multi_compile')
            mode,ins=admit_scene(scene)
            # Canonical ordering for placement-list permutation of the same snapshot.
            snapshot={'sceneSha256':sha(canon(dict(scene,instances=sorted(ins,key=lambda i:i['id'])))),
                      'bindings':[[i['id'],m['packages'][i['package']]['raw_sha256'],sha(canon(pkgs[i['package']]['model'])),sha(canon(i))] for i in sorted(ins,key=lambda i:i['id'])]}
            graphs=[(None,*multi_compile(pkgs,scene,scene['expr']))] if mode=='world' else [(i,*multi_compile(pkgs,scene,i['id'])) for i in sorted(ins,key=lambda i:i['id'])]
            scenes[k]=(mode,snapshot,graphs)
        out=[]
        for row in m['rows']:
            active_query.update(row=row['id'],scene=row['scene'],stage='multi')
            mode,snapshot,graphs=scenes[row['scene']];r=row['ray'];admit_ray(r)
            parts=[]
            for i,shape,occ,owners in graphs:
                res=algebraic_trace(dict(name=row['id'],shape=shape,**r));c=c2_certificate(res['hit'],shape,occ,None,None,None,(mode,snapshot,owners,i));parts.append({'instance':None if i is None else i['id'],'result':res,'occurrences':occ,'c2':c})
            bad=[p['result']['status'] for p in parts if p['result']['status'].startswith('UNSUPPORTED')];hits=[p for p in parts if p['result']['status']=='HIT']
            def rk(k):return Root(q=Q(k[1])) if k[0]=='Q' else Root(p=tuple(k[1:4]),ordinal=k[4])
            def compare_hit(a,b):
                c=compare(rk(a['result']['hit']['t']),rk(b['result']['hit']['t']))
                if c:return c
                def rank(p):return min((-v[3],v[0],v[1]) for v in p['c2']['visibleMaterialContributorId'])
                x,y=rank(a),rank(b);return (x>y)-(x<y)
            status='UNSUPPORTED_SINGULAR_BOUNDARY' if 'UNSUPPORTED_SINGULAR_BOUNDARY' in bad else 'UNSUPPORTED_RAY_ON_SURFACE' if bad else 'HIT' if hits else 'MISS'
            winner=min(hits,key=cmp_to_key(compare_hit)) if status=='HIT' else None
            out.append({'id':row['id'],'status':status,'parts':parts,'selected':None if winner is None else {'instance':winner['instance'],'t':winner['result']['hit']['t'],'c2':winner['c2']}})
        return out

    # B2c.7: independent ray/cell producers; no full-ray trace in this mode.
    def fragment_cli(m,pkgs):
        def rk(k):return Root(q=Q(k[1])) if k[0]=='Q' else Root(p=tuple(k[1:4]),ordinal=k[4])
        def floor(x):return x.numerator//x.denominator
        def grid_ray(r,i):
            o,d=[list(map(Q,r[k])) for k in ('o','d')]
            if i is None:return o,d
            R=i['rotation'];T=i['translation'];sc=Q(i['scale'])
            return ([sum(R[a][j]*(o[a]-Q(T[a])) for a in range(3))/sc for j in range(3)],
                    [sum(R[a][j]*d[a] for a in range(3))/sc for j in range(3)])
        def cells(r,i,lev):
            o,d=grid_ray(r,i);n,f=map(Q,(r['near'],r['far']));scale=2**lev
            o=[a*scale for a in o];d=[b*scale for b in d];cuts={n,f}
            for a,b in zip(o,d):
                if not b:continue
                x,y=sorted((a+b*n,a+b*f))
                for j in range(floor(x)+1,floor(y)+1):
                    t=(j-a)/b
                    if n<t<f:
                        cuts.add(t)
                        # Each distinct open interval has a distinct grid address:
                        # an affine ray is monotone in each nonconstant coordinate.
                        # Thus more than 8193 cuts implies more than 8192 cells.
                        require(len(cuts)<=8193,'FRAGMENT_RAY_CELL_LIMIT')
            cuts=sorted(cuts)
            def cell(t):return tuple(floor(a+b*t) for a,b in zip(o,d))
            # Preserve endpoint-only owning cells (opposite axis directions).
            addresses=set()
            for t in cuts:
                addresses.add(cell(t));require(len(addresses)<=8192,'FRAGMENT_RAY_CELL_LIMIT')
            for a,b in zip(cuts,cuts[1:]):
                addresses.add(cell((a+b)/2));require(len(addresses)<=8192,'FRAGMENT_RAY_CELL_LIMIT')
            for addr in sorted(addresses):
                lo,hi=n,f
                for a,b,j in zip(o,d,addr):
                    if not b:require(j<=a<j+1,'CELL_PARALLEL');continue
                    l,h=sorted(((j-a)/b,(j+1-a)/b));lo=max(lo,l);hi=min(hi,h)
                require(lo<=hi,'CELL_CLIP');yield addr,lo,hi,o,d
        def rank(p):return min((-x[3],x[0],x[1]) for x in p['c2']['visibleMaterialContributorId'])
        def better(a,b):
            c=compare(rk(a['t']),rk(b['t']))
            if c:return a if c<0 else b
            return a if rank(a)<=rank(b) else b
        def combine(records):
            flags=set();hit=None
            for flags0,h in records:
                flags.update(flags0)
                if h is not None:hit=h if hit is None else better(hit,h)
            return flags,hit
        def outcome(flags,hit):
            status='UNSUPPORTED_SINGULAR_BOUNDARY' if 'singular' in flags else 'UNSUPPORTED_RAY_ON_SURFACE' if 'interval' in flags else 'HIT' if hit else 'MISS'
            return dict(status=status,selected=hit if status=='HIT' else None)
        out=[]
        for row in m['rows']:
            active_query.update(row=row['id'],scene=row['scene'],stage='fragment')
            r=row['ray'];admit_ray(r);scene=m['scenes'][row['scene']];mode,ins=admit_scene(scene);ins=sorted(ins,key=lambda x:x['id'])
            snapshot={'sceneSha256':sha(canon(dict(scene,instances=ins))), 'bindings':[[i['id'],m['packages'][i['package']]['raw_sha256'],sha(canon(pkgs[i['package']]['model'])),sha(canon(i))] for i in ins]}
            graphs=[(None,*multi_compile(pkgs,scene,scene['expr']))] if mode=='world' else [(i,*multi_compile(pkgs,scene,i['id'])) for i in ins]
            levels=[]
            for lev in (0,1,2):
                payloads=[]
                for i,shape,occ,owners in graphs:
                    iid=None if i is None else i['id']
                    for addr,lo,hi,o,d in cells(r,i,lev):
                        # Each producer reads the immutable full graph, but traces only its closed cell clip.
                        res=algebraic_trace(dict(name=row['id'],shape=shape,**dict(r,near=str(lo),far=str(hi))),cell=True)
                        def owns(p):
                            t=rk(p['t'])
                            return all(compare(t.affine(a,b),Root(q=Q(j)))>=0 and compare(t.affine(a,b),Root(q=Q(j+1)))<0 for a,b,j in zip(o,d,addr))
                        pts=[p for p in res['points'] if owns(p)];flags=set();hits=[]
                        if any(p['status']=='UNSUPPORTED_SINGULAR_BOUNDARY' for p in pts+res['intervals']):flags.add('singular')
                        if any(p['status']=='BOUNDARY' for p in res['intervals']):flags.add('interval')
                        for p in pts:
                            if p['status']=='BOUNDARY':
                                c=c2_certificate(p,shape,occ,None,None,None,(mode,snapshot,owners,i))
                                require(c['fragments'][lev]['address'][4]==list(addr),'FRAGMENT_OWNER')
                                hits.append(dict(instance=iid,t=p['t'],c2=c))
                        payloads.append(dict(instance=iid,cell=list(addr),clip=[str(lo),str(hi)],trace=res,owned=[p['t'] for p in pts],flags=sorted(flags),hits=hits))
                # Serialize and read local records before reducing. Empty group records are explicit.
                payloads=json.loads(canon(payloads));variants=[]
                for groups in (1,8,64):
                    for reverse in (False,True):
                        buckets=[[] for _ in range(groups)]
                        for j,p in enumerate(payloads):
                            h=None
                            for x in p['hits']:h=x if h is None else better(h,x)
                            buckets[j%groups].append((p['flags'],h))
                        if reverse:buckets=[list(reversed(b)) for b in reversed(buckets)]
                        flags,hit=combine(combine(b) for b in buckets)
                        variants.append(dict(groups=groups,reverse=reverse,**outcome(flags,hit)))
                levels.append(dict(level=lev,payloads=payloads,variants=variants))
            out.append(dict(id=row['id'],levels=levels))
        return out

    def sha(b):return hashlib.sha256(b).hexdigest()
    def canon(x):return json.dumps(x,sort_keys=True,separators=(',',':')).encode()
    require(len(argv)==3,'usage: oracle.py algebraic <inputs> <manifest-sha> <output>')
    root=pathlib.Path(argv[0]);out=pathlib.Path(argv[2]);require(not out.exists(),'OUTPUT_EXISTS')
    raw=(root/'manifest.json').read_bytes();require(sha(raw)==argv[1],'MANIFEST_IDENTITY')
    active_query.update(stage='manifest_decode');m=budget_guard(lambda:json.loads(raw,parse_int=lambda v:int(parse_integer(v))))
    require(m.get('schema')==('r0b-f06-multi/1' if multi else 'r0b-f06-algebraic/1'),'MANIFEST_SCHEMA');rows=m['rows'];ids=[r['id'] for r in rows]
    require(bool(ids) and all(isinstance(k,str) and k for k in ids) and len(set(ids))==len(ids),'REPLAY_CARDINALITY')
    pkgs={}
    for k,v in m['packages'].items():
        name=v['file'];require(pathlib.Path(name).name==name,'PACKAGE_PATH');b=(root/name).read_bytes();require(sha(b)==v['raw_sha256'],'PACKAGE_IDENTITY')
        active_query.update(stage='package_decode',scene=k);pkgs[k]=budget_guard(lambda:json.loads(b,parse_int=lambda v:int(parse_integer(v))))
    if fragment:
        results=budget_guard(lambda:fragment_cli(m,pkgs));require([r['id'] for r in results]==ids,'REPLAY_CARDINALITY')
        b=canon({'schema':'r0b-f06-fragment-result/1','manifest_sha256':argv[1],'rows':results});out.write_bytes(b);print(json.dumps({'rows':len(results),'sha256':sha(b)}));return 0
    if multi:
        results=budget_guard(lambda:multi_cli(m,pkgs));require([r['id'] for r in results]==ids,'REPLAY_CARDINALITY')
        b=canon({'schema':'r0b-f06-multi-result/1','manifest_sha256':argv[1],'rows':results});out.write_bytes(b);print(json.dumps({'rows':len(results),'sha256':sha(b)}));return 0
    scenes={}
    for k,s in m['scenes'].items():
        active_query.update(row=None,scene=k,stage='single_compile')
        shape,occ=budget_guard(lambda:shape_from_bytes(pkgs[s['instances'][0]['package']],s));scenes[k]=(shape,occ)
    results=[]
    for row in rows:
        active_query.update(row=row['id'],scene=row['scene'],stage='c2' if c2 else 'single')
        shape,occ=scenes[row['scene']];r=row['ray'];budget_guard(lambda:admit_ray(r))
        result=budget_guard(lambda:algebraic_trace(dict(name=row['id'],shape=shape,**r)));record={'id':row['id'],'result':result,'occurrences':occ}
        if c2:
            scene=m['scenes'][row['scene']];pkg=scene['instances'][0]['package'];record['c2']=budget_guard(lambda:c2_certificate(result['hit'],shape,occ,pkgs[pkg],scene,m['packages'][pkg]['raw_sha256']))
        results.append(record)
    require([r['id'] for r in results]==ids,'REPLAY_CARDINALITY')
    b=canon({'schema':'r0b-f06-c2-result/1' if c2 else 'r0b-f06-algebraic-result/1','manifest_sha256':argv[1],'rows':results});out.write_bytes(b)
    print(json.dumps({'rows':len(results),'sha256':sha(b)}));return 0

if __name__=='__main__':
    import sys
    if len(sys.argv)>1 and sys.argv[1]=='algebraic-fragment':
        raise SystemExit(b2c_algebraic_cli(sys.argv[2:],multi=True,fragment=True))
    if len(sys.argv)>1 and sys.argv[1]=='algebraic-multi':
        raise SystemExit(b2c_algebraic_cli(sys.argv[2:],multi=True))
    if len(sys.argv)>1 and sys.argv[1]=='algebraic-c2':
        raise SystemExit(b2c_algebraic_cli(sys.argv[2:],c2=True))
    if len(sys.argv)>1 and sys.argv[1]=='algebraic':
        raise SystemExit(b2c_algebraic_cli(sys.argv[2:]))
    raise SystemExit(b2b_fragment_cli(sys.argv[1:]))
