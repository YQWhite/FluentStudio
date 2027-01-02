import {useEffect, useState} from 'react';
import type {Tournament} from '../../shared/tournaments.mjs';

type TableRow = {teamId:string; name:string; played:number; won:number; drawn:number;
  lost:number; mapsFor:number; mapsAgainst:number; points:number};

export function useStandings(tournament?:Tournament,stage='',group=''){
  const [rows,setRows] = useState<TableRow[]>([]);
  const id = tournament?.id, revision = tournament?.updatedAt;
  useEffect(()=>{
    setRows([]);
    if(!id)return;
    const request=new AbortController();
    const params=new URLSearchParams({id,stage,group});
    void fetch('/api/tournament-standings?'+params,{signal:request.signal})
      .then(r=>r.ok?r.json():[])
      .then(list=>{if(!request.signal.aborted) setRows(list)})
      .catch(()=>{if(!request.signal.aborted)setRows([])});
    return ()=>request.abort();
  },[id,revision,stage,group]);
  return rows;
}