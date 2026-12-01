// An overlapping Render rollout must not acquire the old worker's lease
// before it has passed platform health checks. Standby serves health only
// and never dispatches Link/MCP until the old connection releases its lock.
export function createRelayLease({pool,onAcquire,onLost,retryMs=1000,schedule=setTimeout,cancel=clearTimeout}){
  let client=null,timer=null,stopping=false,pending=false,active=false;
  async function attempt(){
    if(stopping||pending||active)return;
    pending=true;
    let candidate;
    try{
      candidate=await pool.connect();
      const result=await candidate.query('SELECT pg_try_advisory_lock(14729013,20261121) AS acquired');
      if(stopping){candidate.release(true);return;}
      if(result.rows[0]?.acquired!==true){candidate.release();candidate=null;return;}
      client=candidate;candidate=null;active=true;
      const lost=()=>{if(!stopping&&active){active=false;onLost();}};
      client.on('error',lost);client.on('end',lost);
      onAcquire();
    }catch(error){
      if(candidate)candidate.release(true);
      if(active){active=false;onLost(error);}
    }finally{
      pending=false;
      if(!stopping&&!active)timer=schedule(()=>{timer=null;void attempt();},retryMs);
    }
  }
  return {
    start:attempt,
    get active(){return active&&!stopping;},
    stop(){stopping=true;active=false;if(timer!==null)cancel(timer);timer=null;
      // Do not unlock here. The owner must close its sockets and exit first.
      // PostgreSQL releases the session lock when the process disconnects.
    }
  };
}
