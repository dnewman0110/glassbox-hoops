"""Build formula-input datasets from raw ESPN box scores (hoopR-mbb-data), per season and date window."""
import json, sys, numpy as np, pandas as pd
import os
D=os.environ.get('HOOPR_DIR','../../hoopR-mbb-data')+'/mbb'; OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'data')
HCA=1.4  # points per 100 possessions, per side
TCOLS={'field_goals_made':'fgm','field_goals_attempted':'fga','three_point_field_goals_made':'fg3m','free_throws_made':'ftm',
 'free_throws_attempted':'fta','offensive_rebounds':'orb','defensive_rebounds':'drb','total_rebounds':'trb','assists':'ast',
 'steals':'stl','blocks':'blk','total_turnovers':'tov','fouls':'pf','team_score':'pts'}

def load(y):
    tb=pd.read_parquet(f'{D}/team_box/parquet/team_box_{y}.parquet')
    pb=pd.read_parquet(f'{D}/player_box/parquet/player_box_{y}.parquet')
    sc=pd.read_parquet(f'{D}/schedules/parquet/mbb_schedule_{y}.parquet')[['game_id','neutral_site','home_id','home_conference_id','away_id','away_conference_id']]
    g=tb.groupby('team_id').size(); d1=set(g[g>=20].index)
    t=tb[['game_id','game_date','team_id','team_location','team_home_away','opponent_team_id']+list(TCOLS)].rename(columns=TCOLS)
    for c in TCOLS.values(): t[c]=pd.to_numeric(t[c],errors='coerce').fillna(0.0)
    o=t[['game_id','team_id']+list(TCOLS.values())].rename(columns={c:'o_'+c for c in TCOLS.values()}).rename(columns={'team_id':'opponent_team_id'})
    t=t.merge(o,on=['game_id','opponent_team_id'])
    t=t.merge(sc[['game_id','neutral_site']].drop_duplicates('game_id'),on='game_id',how='left'); t['neutral_site']=t.neutral_site.fillna(False).astype(bool)
    p1=t.fga-t.orb+t.tov+0.44*t.fta; p2=t.o_fga-t.o_orb+t.o_tov+0.44*t.o_fta
    t['game_date']=t.game_date.astype(str); pb['game_date']=pb.game_date.astype(str)
    t['poss']=0.5*(p1+p2); t=t[t.poss>30]
    t['d1game']=t.team_id.isin(d1)&t.opponent_team_id.isin(d1)
    t['loc']=np.where(t.neutral_site,0,np.where(t.team_home_away=='home',1,-1))
    pb=pb[(~pb.did_not_play.fillna(False))&pb.minutes.notna()&pb.athlete_id.notna()&(pb.minutes>0)].drop_duplicates(['game_id','athlete_id'])
    pb=pb[pb.team_id.isin(d1)]
    conf={}
    for side in ('home','away'):
        for tid,c in sc[[f'{side}_id',f'{side}_conference_id']].dropna().itertuples(index=False): conf[int(tid)]=f'conf {int(c)}'
    return t,pb,d1,conf

def adjusted(t):
    g=t[t.d1game].copy(); g['oe']=100*g.pts/g.poss; g['de']=100*g.o_pts/g.poss
    avg=g.oe.mean(); teams=sorted(set(g.team_id)); ao=pd.Series(avg,index=teams); ad=pd.Series(avg,index=teams)
    for _ in range(40):
        g['opp_d']=g.opponent_team_id.map(ad); g['opp_o']=g.opponent_team_id.map(ao)
        ao=(g.oe-(g.opp_d-avg)-HCA*g['loc']).groupby(g.team_id).mean()
        ad=(g.de-(g.opp_o-avg)+HCA*g['loc']).groupby(g.team_id).mean()
    raw=(g.oe-g.de).groupby(g.team_id).mean()
    return ao,ad,raw

def build(t,pb,d1,conf,season,label,lo=None,hi=None):
    if lo: t=t[t.game_date>=lo]; pb=pb[pb.game_date>=lo]
    if hi: t=t[t.game_date<hi]; pb=pb[pb.game_date<hi]
    ao,ad,raw=adjusted(t)
    cols=list(TCOLS.values()); T=t[t.team_id.isin(d1)].groupby('team_id')[cols+['o_'+c for c in cols]+['poss']].sum()
    T['games']=t[t.team_id.isin(d1)].groupby('team_id').size(); T['wins']=t[t.team_id.isin(d1)].assign(w=lambda d:d.pts>d.o_pts).groupby('team_id').w.sum()
    names=t.drop_duplicates('team_id').set_index('team_id').team_location
    teams=[]
    for tid,r in T.iterrows():
        a=float(ao.get(tid,np.nan)-ad.get(tid,np.nan)) if tid in ao.index else None
        teams.append(dict(id=int(tid),name=str(names[tid]),conf=conf.get(int(tid),''),games=int(r.games),wins=int(r.wins),losses=int(r.games-r.wins),
          adjO=None if a is None else round(float(ao[tid]),1),adjD=None if a is None else round(float(ad[tid]),1),
          adjNet=None if a is None else round(a,2),sos=None if a is None else round(a-float(raw[tid]),2)))
    pc={'minutes':'mp','field_goals_made':'fgm','field_goals_attempted':'fga','three_point_field_goals_made':'fg3m','free_throws_made':'ftm',
        'free_throws_attempted':'fta','offensive_rebounds':'orb','defensive_rebounds':'drb','rebounds':'trb','assists':'ast','steals':'stl',
        'blocks':'blk','turnovers':'tov','fouls':'pf','points':'pts'}
    q=pb.rename(columns=pc); 
    for c in pc.values(): q[c]=pd.to_numeric(q[c],errors='coerce').fillna(0.0)
    P=q.groupby(['athlete_id','team_id']).agg(name=('athlete_display_name','last'),pos=('athlete_position_abbreviation','last'),g=('game_id','nunique'),
        gs=('starter','sum'),**{c:(c,'sum') for c in pc.values()}).reset_index()
    P=P.join(T.add_prefix('T_'),on='team_id'); P=P[P.mp>0]
    Tmp=P.T_games*200.0
    # --- Dean Oliver individual offensive rating (Basketball on Paper; Basketball-Reference formulation) ---
    e=1e-9
    tft=P.T_ftm/(P.T_fta+e); ft=np.where(P.fta>0,P.ftm/(P.fta+e),0)
    qast=((P.mp/(Tmp/5))*(1.14*((P.T_ast-P.ast)/(P.T_fgm+e))))+((((P.T_ast/Tmp)*P.mp*5-P.ast)/((P.T_fgm/Tmp)*P.mp*5-P.fgm+e))*(1-(P.mp/(Tmp/5))))
    qast=np.clip(qast,0,1)
    ppfg=np.where(P.fga>0,(P.pts-P.ftm)/(2*P.fga+e),0)
    fg_part=P.fgm*(1-0.5*ppfg*qast)
    ast_part=0.5*(((P.T_pts-P.T_ftm)-(P.pts-P.ftm))/(2*(P.T_fga-P.fga)+e))*P.ast
    ft_part=(1-(1-ft)**2)*0.4*P.fta
    t_scp=P.T_fgm+(1-(1-tft)**2)*P.T_fta*0.4
    t_orbp=P.T_orb/(P.T_orb+(P.T_o_trb-P.T_o_orb)+e)
    t_play=t_scp/(P.T_fga+P.T_fta*0.4+P.T_tov+e)
    t_orbw=((1-t_orbp)*t_play)/((1-t_orbp)*t_play+t_orbp*(1-t_play)+e)
    orb_part=P.orb*t_orbw*t_play
    scposs=(fg_part+ast_part+ft_part)*(1-(P.T_orb/(t_scp+e))*t_orbw*t_play)+orb_part
    totposs=scposs+(P.fga-P.fgm)*(1-1.07*t_orbp)+((1-ft)**2)*0.4*P.fta+P.tov
    pp_fg=2*(P.fgm+0.5*P.fg3m)*(1-0.5*ppfg*qast)
    pp_ast=2*((P.T_fgm-P.fgm+0.5*(P.T_fg3m-P.fg3m))/(P.T_fgm-P.fgm+e))*0.5*(((P.T_pts-P.T_ftm)-(P.pts-P.ftm))/(2*(P.T_fga-P.fga)+e))*P.ast
    pp_orb=P.orb*t_orbw*t_play*(P.T_pts/(t_scp+e))
    pprod=(pp_fg+pp_ast+P.ftm)*(1-(P.T_orb/(t_scp+e))*t_orbw*t_play)+pp_orb
    P['ortg']=np.where(totposs>5,100*pprod/(totposs+e),np.nan)
    # --- Dean Oliver individual defensive rating ---
    dor=P.T_o_orb/(P.T_o_orb+P.T_drb+e); dfg=P.T_o_fgm/(P.T_o_fga+e)
    fmwt=(dfg*(1-dor))/(dfg*(1-dor)+(1-dfg)*dor+e)
    stops1=P.stl+P.blk*fmwt*(1-1.07*dor)+P.drb*(1-fmwt)
    oft=P.T_o_ftm/(P.T_o_fta+e)
    stops2=(((P.T_o_fga-P.T_o_fgm-P.T_blk)/Tmp)*fmwt*(1-1.07*dor)+((P.T_o_tov-P.T_stl)/Tmp))*P.mp+(P.pf/(P.T_pf+e))*0.4*P.T_o_fta*(1-oft)**2
    stop_pct=((stops1+stops2)*Tmp)/(P.T_poss*P.mp+e)
    tdrtg=100*P.T_o_pts/P.T_poss
    dpts=P.T_o_pts/(P.T_o_fgm+(1-(1-oft)**2)*P.T_o_fta*0.4+e)
    P['drtg']=tdrtg+0.2*(100*dpts*(1-stop_pct)-tdrtg)
    P['usg']=100*((P.fga+0.44*P.fta+P.tov)*(Tmp/5))/(P.mp*(P.T_fga+0.44*P.T_fta+P.T_tov)+e)
    P['ts']=np.where(P.fga+P.fta>0,P.pts/(2*(P.fga+0.44*P.fta)+e),np.nan)
    f=lambda v,d=2:None if v is None or not np.isfinite(v) else round(float(v),d)
    players=[dict(id=f"{int(r.athlete_id)}:{int(r.team_id)}",aid=int(r.athlete_id),name=str(r['name']),teamId=int(r.team_id),pos=str(r.pos or ''),g=int(r.g),gs=int(r.gs),
        min=f(r.mp,0),pts=f(r.pts,0),reb=f(r.trb,0),ast=f(r.ast,0),tov=f(r.tov,0),stl=f(r.stl,0),blk=f(r.blk,0),
        usg=f(r.usg),ortg=f(r.ortg),drtg=f(r.drtg),ts=f(r.ts,4)) for _,r in P.iterrows()]
    ds=dict(meta=dict(season=season,seasonLabel=f'{season-1}-{str(season)[2:]}',window=label,demo=False,source='ESPN box scores via sportsdataverse/hoopR-mbb-data; advanced stats computed here'),teams=teams,players=players)
    json.dump(ds,open(f'{OUT}/{season}_{label}.json','w'))
    return ds

if __name__=='__main__':
    import os; os.makedirs(OUT,exist_ok=True)
    for y in (2025,2026):
        t,pb,d1,conf=load(y); cut=f'{y}-02-01'
        for label,lo,hi in (('full',None,None),('pre',None,cut),('post',cut,None)):
            ds=build(t,pb,d1,conf,y,label,lo,hi); P=pd.DataFrame(ds['players']); reg=P[P['min']>300] if label=='full' else P
            print(y,label,len(ds['teams']),'teams',len(P),'players | regular medians: ortg',reg.ortg.median(),'drtg',reg.drtg.median(),'usg',reg.usg.median(),'ts',reg.ts.median())
        g=t[t.d1game&(t.team_home_away=='home')&(t.game_date>=cut)][['game_id','game_date','team_id','opponent_team_id','pts','o_pts','neutral_site']]
        g.columns=['game_id','date','home','away','hpts','apts','neutral']; g.to_json(f'{OUT}/{y}_post_games.json',orient='records')
        print(y,'post-cutoff D-I games',len(g))
        T=pd.DataFrame(build(t,pb,d1,conf,y,'full')['teams']).sort_values('adjNet',ascending=False)
        print(T.head(8)[['name','games','wins','adjO','adjD','adjNet','sos']].to_string(index=False))
