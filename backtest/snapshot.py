"""Builds a current-season dataset from the same public box scores, for previewing the site with real numbers."""
import json, os, sys, pandas as pd, numpy as np
import prep
y=int(sys.argv[1]) if len(sys.argv)>1 else 2027
st=pd.read_parquet(f'{prep.D}/standings/parquet/standings_{y}.parquet').drop_duplicates('team_id')
conf={int(t):str(c) for t,c in zip(st.team_id,st.group_short_name)}
tb=pd.read_parquet(f'{prep.D}/team_box/parquet/team_box_{y}.parquet')
t,pb,_,_=prep.load(y)                       # load() guesses D-I from game counts; standings are authoritative mid-season
d1=set(conf); t['d1game']=t.team_id.isin(d1)&t.opponent_team_id.isin(d1)
raw=pd.read_parquet(f'{prep.D}/player_box/parquet/player_box_{y}.parquet')
raw=raw[(~raw.did_not_play.fillna(False))&raw.minutes.notna()&raw.athlete_id.notna()&(raw.minutes>0)].drop_duplicates(['game_id','athlete_id'])
raw['game_date']=raw.game_date.astype(str); pb=raw[raw.team_id.isin(d1)]
ds=prep.build(t,pb,d1,conf,y,'current')
ds['meta'].update(updatedAt=str(tb.game_date.max())+'T23:59:00Z',source='ESPN box scores via sportsdataverse/hoopR-mbb-data (snapshot)',demo=False,snapshot=True)
for p in ds['players']: p.pop('aid',None)
out=sys.argv[2] if len(sys.argv)>2 else os.path.join(prep.OUT,f'{y}_current.json'); json.dump(ds,open(out,'w'),separators=(',',':'))
print(len(ds['teams']),'teams',len(ds['players']),'players through',tb.game_date.max(),'->',out, os.path.getsize(out)//1024,'KB')
