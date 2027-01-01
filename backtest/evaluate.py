"""Scores the ratings in data/ratings.json against what actually happened. Prints the tables in BACKTEST.md."""
import json, os, re, numpy as np, pandas as pd
D=os.path.join(os.path.dirname(os.path.abspath(__file__)),'data'); R=json.load(open(f'{D}/ratings.json')); pd.set_option('display.width',250)
AP={2025:['Cooper Flagg','Johni Broome','Walter Clayton Jr.','Mark Sears','Braden Smith','JT Toppin','Kam Jones','John Tonje','PJ Haggerty','RJ Luis Jr.','Ryan Kalkbrenner','Zakai Zeigler','Eric Dixon','LJ Cryer','Hunter Dickinson'],
    2026:['Cameron Boozer','AJ Dybantsa','Yaxel Lendeborg','Darius Acuff Jr.','JT Toppin','Caleb Wilson','Joshua Jefferson','Braden Smith','Jeremy Fears Jr.','Keaton Wagler','Kingston Flemings','Labaron Philon Jr.','Thomas Haugh','Christian Anderson','Graham Ike']}
norm=lambda s:re.sub(r'[^a-z]','',s.lower())
def games(y):
    g=pd.DataFrame(json.load(open(f'{D}/{y}_post_games.json'))); g['margin']=g.hpts-g.apts; g['homef']=(~g.neutral).astype(float); return g
def predict(rating):   # rating(y) -> {team id: value}. Slope and home edge are always fit on the OTHER season.
    res={}
    def dd(y):
        g=games(y); m=rating(y); g['diff']=g.home.astype(str).map(m)-g.away.astype(str).map(m); return g.dropna(subset=['diff'])
    for y,o in ((2025,2026),(2026,2025)):
        g,go=dd(y),dd(o); c=np.linalg.lstsq(np.c_[go['diff'],go.homef],go.margin,rcond=None)[0]; p=c[0]*g['diff']+c[1]*g.homef
        res[y]=(((p>0)==(g.margin>0)).sum(),(p-g.margin).abs().sum(),len(g))
    n=res[2025][2]+res[2026][2]
    return dict(acc_2025=res[2025][0]/res[2025][2],acc_2026=res[2026][0]/res[2026][2],acc=(res[2025][0]+res[2026][0])/n,mae=(res[2025][1]+res[2026][1])/n,games=n)
def winpct(y):
    return {str(t['id']):t['wins']/max(1,t['games']) for t in json.load(open(f'{D}/{y}_pre.json'))['teams']}
rows=[dict(method=k,**predict(lambda y:v[f'{y}_pre'])) for k,v in R['blends'].items()]
rows.append(dict(method='baseline: win-loss record',**predict(winpct)))
g=pd.concat([games(2025),games(2026)]); hn=g[~g.neutral]
rows.append(dict(method='baseline: always pick the home team',acc_2025=np.nan,acc_2026=np.nan,acc=(hn.margin>0).mean(),mae=np.nan,games=len(hn)))
T1=pd.DataFrame(rows); print('1. TEAM RATINGS — built from games before Feb 1, predicting every D-I game after\n',T1.round(4).to_string(index=False))
rows=[]; ap={}
for k,v in R['variants'].items():
    r=dict(variant=k); r['roster_only_acc']=predict(lambda y:v[f'{y}_pre']['roster'])['acc']; r['team_acc']=predict(lambda y:v[f'{y}_pre']['blend'])['acc']
    rk=[]
    for y in (2025,2026):
        P=pd.DataFrame(v[f'{y}_full']['players']); P['n']=P.name.map(norm)
        for n in AP[y]:
            h=P[P.n==norm(n)]; rk.append((y,n,int(h['rank'].min()) if len(h) else None))
    ap[k]=rk; a=np.array([x[2] for x in rk if x[2]])
    r.update(ap_found=len(a),ap_median_rank=float(np.median(a)),ap_in_top25=int((a<=25).sum()),ap_in_top50=int((a<=50).sum()),ap_in_top100=int((a<=100).sum()))
    sp=[]
    for y in (2025,2026):
        a_,b_=pd.DataFrame(v[f'{y}_pre']['players']),pd.DataFrame(v[f'{y}_post']['players']); m=a_.merge(b_,on='id'); m=m[m.q_x&m.q_y]; sp.append(np.corrcoef(m.ovr_x,m.ovr_y)[0,1])
    r['split_half_r']=float(np.mean(sp))
    P=pd.concat([pd.DataFrame(v[f'{y}_full']['players']) for y in (2025,2026)]); Q=P[P.q]; top=P[P['rank']<=100]
    r.update(guard_avg=Q[Q.pos.str.contains('G')].ovr.mean(),big_avg=Q[~Q.pos.str.contains('G')].ovr.mean(),guards_pct_top100=(top.pos.str.contains('G')).mean()*100,under_10ppg_in_top100=int((top.ppg<10).sum()))
    a_,b_=[pd.DataFrame(v[f'{y}_full']['players']).assign(aid=lambda d:d.id.str.split(':').str[0]).query('q').sort_values('mpg').drop_duplicates('aid',keep='last') for y in (2025,2026)]
    m=a_.merge(b_,on='aid'); r['year_to_year_r']=float(np.corrcoef(m.ovr_x,m.ovr_y)[0,1]); r['returning_players']=len(m)
    rows.append(r)
T2=pd.DataFrame(rows); print('\n2. PLAYER RATINGS — formula variants\n',T2.round(3).T.to_string())
Q=pd.concat([pd.DataFrame(R['variants'][k][f'{y}_full']['players']) for y in (2025,2026)]); Q=Q[Q.q]; print('guards are',round(Q.pos.str.contains('G').mean()*100,1),'% of regulars')
ship=[k for k in R['variants'] if k.startswith('SHIPPED')][0]; first=list(R['variants'])[0]
print('\n3. AP ALL-AMERICANS — national rank, first formula -> shipped'); [print(f' {y} {n}: {a} -> {b}') for (y,n,a),(_,_,b) in zip(ap[first],ap[ship])]
for y in (2025,2026):
    P=pd.DataFrame(R['variants'][ship][f'{y}_full']['players']); q=P[P.q]
    print(f'\n{y-1}-{str(y)[2:]} top 15 players (shipped formula)'); print(P.head(15)[['rank','ovr','name','team','pos','ppg','rpg','apg']].to_string(index=False))
    print(' scale: regulars',len(q),'median',q.ovr.median(),'75th',round(q.ovr.quantile(.75),1),'95th',round(q.ovr.quantile(.95),1),'| 90+:',int((P.ovr>=90).sum()),'| 99:',int((P.ovr>=99).sum()))
    print(' top 10 teams:',', '.join(f'{n} {o}' for n,o in R['variants'][ship][f'{y}_full']['teams']))
json.dump(dict(team=T1.to_dict('records'),player=T2.to_dict('records'),ap={k:ap[k] for k in (first,ship)}),open(f'{D}/results.json','w'),default=float)
