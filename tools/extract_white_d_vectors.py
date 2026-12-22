# -*- coding: utf-8 -*-
import sys, os, re, json, glob, hashlib, collections, time
from pathlib import Path
sys.path.insert(0, r'.temp\pylibs')
sys.path.insert(0, r'.temp')
import pymupdf
from PIL import Image, ImageDraw, ImageFont

ROOT=Path(__file__).resolve().parent.parent
# --- glyph norm signature ---
def norm_sig(d):
    r=d['rect']; x0,y0=r.x0,r.y0; parts=[]
    for it in d['items']:
        op=it[0]
        if op=='l': parts.append('l%.1f,%.1f,%.1f,%.1f'%(it[1].x-x0,it[1].y-y0,it[2].x-x0,it[2].y-y0))
        elif op=='c': parts.append('c%.1f,%.1f,%.1f,%.1f,%.1f,%.1f,%.1f,%.1f'%(it[1].x-x0,it[1].y-y0,it[2].x-x0,it[2].y-y0,it[3].x-x0,it[3].y-y0,it[4].x-x0,it[4].y-y0))
        elif op=='re':
            q=it[1]; parts.append('r%.1f,%.1f,%.1f,%.1f'%(q.x0-x0,q.y0-y0,q.x1-x0,q.y1-y0))
        elif op=='qu':
            q=it[1]; parts.append('q'+','.join('%.1f,%.1f'%(getattr(p,'x',p[0])-x0,getattr(p,'y',p[1])-y0) for p in [q.ul,q.ur,q.lr,q.ll]))
        else: parts.append(op)
    return hashlib.md5('|'.join(parts).encode()).hexdigest()[:10]

DIGIT_MAP={'66ea68f06d':'5','728d3462c0':'3','1360a79d67':'2','1ac08795e8':'1','6e1eeb7820':'6','6bfba04613':'7','8e4dceba04':'0','0fd922e344':'4'}

def glyph_img(page, rect, S=8):
    pix=page.get_pixmap(clip=rect, matrix=pymupdf.Matrix(S,S), colorspace=pymupdf.csGRAY)
    im=Image.frombytes('L',(pix.width,pix.height),pix.samples)
    bb=im.point(lambda p:255 if p<200 else 0).getbbox()
    if bb: im=im.crop(bb)
    return im

def norm_vec(im,size=48):
    w,h=im.size; s=max(w,h); c=Image.new('L',(s,s),255); c.paste(im,((s-w)//2,(s-h)//2))
    return list(c.resize((size,size),Image.LANCZOS).get_flattened_data())

def font_glyph(ch,fontfile,size=120):
    try: f=ImageFont.truetype(fontfile,size); bbox=f.getbbox(ch)
    except Exception: return None
    if not bbox: return None
    im=Image.new('L',(bbox[2]-bbox[0]+20,bbox[3]-bbox[1]+20),255)
    ImageDraw.Draw(im).text((10-bbox[0],10-bbox[1]),ch,font=f,fill=0)
    bb=im.point(lambda p:255 if p<200 else 0).getbbox()
    return im.crop(bb) if bb else None

CHORD_CHARS='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789#/+()'
TEMPLATES=[]
for ff in [r'C:\Windows\Fonts\GenBkBasR.ttf', r'C:\Windows\Fonts\GenBkBasB.ttf']:
    for ch in CHORD_CHARS:
        im=font_glyph(ch,ff)
        if im: TEMPLATES.append((ch,norm_vec(im)))
CLASS_CACHE={}
SHARP_SIG='6623eab494'   # 白版矢量升号 ♯ 字形签名
def classify(page,d):
    r=d['rect']; w,h=r.width,r.height
    sig=norm_sig(d)
    if sig==SHARP_SIG: return '#'
    if 1.9<=w<=2.9 and 5.2<=h<=6.3: return 'b'
    if sig in CLASS_CACHE: return CLASS_CACHE[sig]
    im=glyph_img(page,r); v=norm_vec(im)
    best=(999,None)
    for ch,tv in TEMPLATES:
        dist=sum(abs(a-b) for a,b in zip(v,tv))/len(v)
        if dist<best[0]: best=(dist,ch)
    ch=best[1]
    if ch in ('E','F'):
        # E/F 字形极相似（仅底横差异），按底部行最右墨迹位置区分
        iw,ih=im.size
        pts=[x for y in range(int(ih*0.72),ih) for x in range(iw)
             if im.getpixel((x,y))<180]
        right=(max(pts)/iw) if pts and iw else 0.5
        ch='E' if right>0.80 else 'F'
    CLASS_CACHE[sig]=ch
    return ch

def find_title_rows(page,dr):
    """页面上所有歌名行（含加粗字形的 CJK 行；排除普通歌词）"""
    cjk=[d for d in dr if 8.0<=d['rect'].height<=14.0 and 7.0<=d['rect'].width<=15.5 and d['rect'].x0>60 and d['rect'].x1<360]
    cjk.sort(key=lambda d:d['rect'].y1)
    groups=[]; cur=[]
    for d in cjk:
        if cur and abs(d['rect'].y1-cur[-1]['rect'].y1)>2.2:
            if len(cur)>=2: groups.append(cur)
            cur=[d]
        else: cur.append(d)
    if len(cur)>=2: groups.append(cur)
    rows=[]
    for g in groups:
        # 先用少量字形探测是否粗体行（普通歌词行无粗体，快速跳过）
        probes=[g[0], g[len(g)//2], g[-1]]
        if not any(glyph_bold(page,x) for x in probes): continue
        flags=[glyph_bold(page,d) for d in g]
        gx0=min(d['rect'].x0 for d in g); gx1=max(d['rect'].x1 for d in g)
        gy0=min(d['rect'].y0 for d in g); gy1=max(d['rect'].y1 for d in g)
        dashes=[d for d in dr if d not in g and d['rect'].height<=3.2 and d['rect'].width>=4.0 and d['rect'].x0>gx0 and d['rect'].x1<gx1 and gy0-2<=d['rect'].y0<=gy1 and gy0<=d['rect'].y1<=gy1+1]
        row=sorted(g+dashes,key=lambda d:d['rect'].x0)
        fmap={id(x):f for x,f in zip(g,flags)}
        dash_ids={id(x) for x in dashes}
        rflags=[glyph_bold(page,x) if id(x) in dash_ids else fmap.get(id(x),False) for x in row]
        rows.append({'row':row,'flags':rflags,'y0':min(d['rect'].y0 for d in row),'y1':max(d['rect'].y1 for d in row),
                     'len':len(row),'center':(min(d['rect'].x0 for d in row)+max(d['rect'].x1 for d in row))/2})
    rows.sort(key=lambda r:r['y0'])
    return rows

BOLD_CACHE={}
def glyph_bold(page,d):
    sig=norm_sig(d)
    if sig in BOLD_CACHE: return BOLD_CACHE[sig]
    r=d['rect']; S=8
    pix=page.get_pixmap(clip=r,matrix=pymupdf.Matrix(S,S),colorspace=pymupdf.csGRAY)
    W,H=pix.width,pix.height; data=pix.samples
    ink=[[data[y*W+x]<128 for x in range(W)] for y in range(H)]
    pts=[(x,y) for y in range(H) for x in range(W) if ink[y][x]]
    if not pts: BOLD_CACHE[sig]=False; return False
    x0=min(x for x,y in pts); x1=max(x for x,y in pts); y0=min(y for x,y in pts); y1=max(y for x,y in pts)
    sub=[[ink[y][x] for x in range(x0,x1+1)] for y in range(y0,y1+1)]
    h=len(sub); w=len(sub[0]); area=sum(sum(1 for v in row if v) for row in sub)
    if area==0: BOLD_CACHE[sig]=False; return False
    edge=0
    for yy in range(h):
        for xx in range(w):
            if not sub[yy][xx]: continue
            nb=0
            for dy,dx in ((1,0),(-1,0),(0,1),(0,-1)):
                if 0<=yy+dy<h and 0<=xx+dx<w and sub[yy+dy][xx+dx]: nb+=1
            if nb<4: edge+=1
    # 笔画平均厚度（像素/S）：粗体约 1.35~1.75pt，常规约 0.6~1.1pt
    res=(2.0*area/max(1,edge)/S)>=1.22
    BOLD_CACHE[sig]=res
    return res

def make_runs(title,flags):
    # title original; map non-space chars to flags
    out=[]; idx=0
    for ch in title:
        if ch.isspace():
            if out: out[-1]['t']+=ch
            else: out.append({'t':ch,'b':bool(flags[0]) if flags else False})
        else:
            bold=bool(flags[idx]) if idx<len(flags) else False
            idx+=1
            if out and out[-1]['b']==bold: out[-1]['t']+=ch
            else: out.append({'t':ch,'b':bold})
    return out

def find_note_rows(dr,y_min=0):
    cand=[d for d in dr if 6.0<=d['rect'].height<=7.3 and 3.3<=d['rect'].width<=5.3 and d['rect'].y0>=y_min]
    cand.sort(key=lambda d:d['rect'].y0)
    groups=[]; cur=[]
    for d in cand:
        if cur and d['rect'].y0-cur[-1]['rect'].y0>1.0:
            if len(cur)>=5: groups.append(cur)
            cur=[d]
        else: cur.append(d)
    if len(cur)>=5: groups.append(cur)
    out=[]
    for g in groups:
        g=sorted(g,key=lambda d:d['rect'].x0)
        if g[-1]['rect'].x0-g[0]['rect'].x0<120: continue
        out.append(g)
    return out

def decode_row(dr,g):
    dots=[d for d in dr if 0.8<=d['rect'].height<=2.2 and 0.8<=d['rect'].width<=2.2 and abs(d['rect'].width-d['rect'].height)<0.8]
    notes=[]
    for d in g:
        r=d['rect']; key=norm_sig(d); n=DIGIT_MAP.get(key)
        if n is None: continue
        cx=(r.x0+r.x1)/2; hi=lo=0
        for dot in dots:
            dr2=dot['rect']; dcx=(dr2.x0+dr2.x1)/2; dcy=(dr2.y0+dr2.y1)/2
            if abs(dcx-cx)<=2.2:
                if dcy<r.y0-0.2 and dcy>r.y0-9: hi+=1
                elif dcy>r.y1+0.2 and dcy<r.y1+9: lo+=1
        notes.append({'n':int(n),'o':hi-lo,'x0':r.x0,'x1':r.x1,'y0':r.y0})
    return notes

ROOTS=['A','B','C','D','E','F','G','Ab','Bb','Db','Eb','Gb','C#','D#','F#','G#','A#']
_EXT=['','m','M','maj','min','dim','aug','+','sus','add','no','m7','maj7','m9','m6','m11','m13','m7b5','dim7','7m']
_NUM=['','5','6','7','9','11','13']
_SUF=['','sus2','sus4','add9','add2','add4','b5','#5']
_VALID_CHORDS=set()
for _r in ROOTS:
    for _q in _EXT:
        for _n in _NUM:
            for _sf in _SUF:
                _s=_r+_q+_n+_sf
                _VALID_CHORDS.add(_s)
                _VALID_CHORDS.add(_s+'/C')
CHORD_PREFIXES=set()
for _s in _VALID_CHORDS:
    for _i in range(1,len(_s)+1):
        CHORD_PREFIXES.add(_s[:_i])
CHORD_OK_RE=re.compile(r'^[A-G][#b]?(?:m|M|maj|min|dim|aug|sus|add|no|\+|m7|maj7|m9|m6|m11|m13|m7b5|dim7|7m)?(?:5|6|7|9|11|13)?(?:sus2|sus4)?(?:add[0-9]{1,2})?(?:/[A-G][#b]?)?$')

def chord_prefix_ok(txt):
    """和弦拼接前缀合法性：1/2 房子号等孤立数字不并入和弦（Bb7 + 1 不拼成 Bb71）"""
    if not txt or txt[0] not in 'ABCDEFG':
        return False
    if '/' in txt:
        a,b=txt.split('/',1)
        return chord_prefix_ok(a) and (b=='' or re.match(r'^[A-G][#b]?$',b) is not None)
    return txt in CHORD_PREFIXES

def extract_chords(page,dr,notes,rowy):
    band=[]
    for d in dr:
        r=d['rect']
        if rowy-15<=r.y0<=rowy-1.0 and 2.2<=r.height<=7.0 and 1.5<=r.width<=9.0:
            if r.height<2.6 and r.width>4: continue
            if abs(r.width-r.height)<0.3 and r.width<2.6: continue
            band.append(d)
    band.sort(key=lambda d:d['rect'].x0)
    cls=[]
    for d in band:
        ch=classify(page,d)
        if not ch: continue
        r=d['rect']; cls.append({'ch':ch,'x0':r.x0,'x1':r.x1})
    tokens=[]
    for it in cls:
        if tokens and it['x0']-tokens[-1]['x1']<=2.2 and chord_prefix_ok(tokens[-1]['txt']+it['ch']):
            tokens[-1]['txt']+=it['ch']
            tokens[-1]['x1']=it['x1']
        else:
            tokens.append({'txt':it['ch'],'x0':it['x0'],'x1':it['x1']})
    chords=[]
    for t in tokens:
        txt=t['txt'].replace(')','').replace('(','')
        if not txt or txt[0] not in 'ABCDEFG' or len(txt)>10: continue
        if not CHORD_OK_RE.match(txt):
            continue
        best=None; bd=999
        tc=(t['x0']+t['x1'])/2.0
        for i,n in enumerate(notes):
            nc=(n.get('x0',0)+n.get('x1',n.get('x0',0)))/2.0
            dd=abs(tc-nc)
            if dd<bd: bd=dd; best=i
        if best is None or bd>14: continue
        chords.append({'c':txt,'i':best})
    return chords

def _flat_pitches(systems):
    out=[]
    for s in systems:
        for n in s.get('notes',[]): out.append((n.get('n',0),n.get('o',0) or 0))
    return out

def _align_ratio(vsystems, blue_systems):
    import difflib
    wn=_flat_pitches(vsystems); bn=_flat_pitches(blue_systems)
    if not wn or not bn: return 0.0
    bpref=bn[:min(len(bn),len(wn)+24)]
    sm=difflib.SequenceMatcher(None,wn,bpref,autojunk=False)
    matched=sum(i2-i1 for tag,i1,i2,j1,j2 in sm.get_opcodes() if tag=='equal')
    return matched/float(len(wn))

def extract_block(page,dr,title_row,next_y,title):
    title_y1=title_row['y1']
    runs=make_runs(title,title_row['flags'])
    rows=find_note_rows(dr, y_min=title_y1-2)
    if next_y is not None:
        rows=[g for g in rows if min(d['rect'].y0 for d in g) < next_y-2]
    systems=[]
    for g in rows:
        notes=decode_row(dr,g)
        rowy=min(d['rect'].y0 for d in g)
        chords=extract_chords(page,dr,notes,rowy)
        systems.append({'notes':[{'n':x['n'],'o':x['o']} for x in notes],'chords':chords})
    return {'titleRuns':runs,'systems':systems}

def extract_song(pdf_path,title,blue_path=None):
    s=re.sub(r'\s+','',title).replace('\u2014','-').replace('\u2013','-')
    if not s: return None
    doc=pymupdf.open(pdf_path); page=doc[0]; dr=page.get_drawings()
    trows=find_title_rows(page,dr)
    cands=[i for i,r in enumerate(trows) if r['len']==len(s) and abs(r['center']-198.6)<70]
    if not cands: return None
    blue_systems=[]
    if blue_path and os.path.exists(blue_path):
        try:
            bj=json.load(open(blue_path,encoding='utf-8'))
            blue_systems=bj.get('systems') or []
        except Exception:
            blue_systems=[]
    # 页面可能含相邻歌曲；按蓝版音高序列选择本曲对应的歌名块
    blocks=[]
    for i in cands:
        next_y=trows[i+1]['y0'] if i+1<len(trows) else None
        try:
            blk=extract_block(page,dr,trows[i],next_y,title)
        except Exception:
            continue
        if not blk['systems']: continue
        ratio=_align_ratio(blk['systems'],blue_systems) if blue_systems else 0.0
        blocks.append((ratio,abs(trows[i]['center']-198.6),blk))
    if not blocks: return None
    blocks.sort(key=lambda x:(-x[0],x[1]))
    if blue_systems and blocks[0][0] < 0.8:
        return None
    return blocks[0][2]

def main():
    limit = int(sys.argv[1]) if len(sys.argv) > 1 else 0
    songs = json.load(open(ROOT / 'src/static/songs/大本.json', encoding='utf-8'))['songs']
    outdir = ROOT / 'resource/jianpu-json/白版-矢量/大本'
    outdir.mkdir(parents=True, exist_ok=True)
    stats = collections.Counter()
    t0 = time.time()
    for idx, s in enumerate(songs):
        if limit and idx >= limit:
            break
        stem = Path(s['path']).stem
        wp = s.get('whitePdf')
        if not wp:
            stats['no_whitePdf'] += 1
            continue
        p = (ROOT / wp.replace('../', '')).resolve()
        if not p.exists():
            stats['pdf_missing'] += 1
            continue
        blue_path = ROOT / 'resource/jianpu-json/蓝版/大本' / (stem + '.json')
        try:
            res = extract_song(str(p), s.get('title') or '', str(blue_path))
        except Exception as e:
            stats['err'] += 1
            print('ERR', stem, e)
            continue
        if not res or not res.get('systems'):
            stats['no_title_or_sys'] += 1
            continue
        stats['ok'] += 1
        stats['systems'] += len(res['systems'])
        stats['chorded_sys'] += sum(1 for x in res['systems'] if x['chords'])
        stats['chords'] += sum(len(x['chords']) for x in res['systems'])
        (outdir / (stem + '.json')).write_text(
            json.dumps(res, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
        if idx and idx % 100 == 0:
            print('progress', idx, dict(stats), round(time.time() - t0, 1), 's')
    print('stats', dict(stats), 'cache', len(CLASS_CACHE), 'time', round(time.time() - t0, 1))


if __name__ == '__main__':
    main()
