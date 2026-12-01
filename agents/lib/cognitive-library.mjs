// Index over the existing Memory Store V2 database. No independent scheduler or store.
// Only trusted local runtime callers may invoke this API; keys are not authority.
const categories=new Set(['code','experience','knowledge','strategy','reflection','feeling','conversation','hypothesis','decision','unclassified']);
// This is an index of observed lifecycle events; it does not start, stop or revise canonical goals.
const states=new Set(['active','paused','ended','achieved','revised']);
const clean=(v,max=160)=>typeof v==='string'?v.normalize('NFKC').trim().slice(0,max):'';
const words=v=>[...new Set(clean(v,16000).toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu)||[])].slice(0,128);
const aliases={minne:'memory',minnet:'memory',kontinuitet:'continuity',självständighet:'autonomy',autonomi:'autonomy',felsökning:'debugging',kod:'code',känsla:'feeling',reflektion:'reflection',delmål:'subgoal'};
const terms=v=>[...new Set(words(v).flatMap(w=>[w,Object.hasOwn(aliases,w)?aliases[w]:w]))];
const validId=v=>{const id=clean(v);if(!id||id!==v)throw Error('COGNITIVE_ID_INVALID');return id};
export function classifyMemory(type){
  return ({code_snippet:'code',error_log:'experience',action_result:'experience',fact:'knowledge',concept:'knowledge'})[type]||'unclassified';
}
export function createCognitiveLibrary(db){
  if(!db)throw Error('COGNITIVE_STORE_UNAVAILABLE');
  db.exec(`
    CREATE TABLE IF NOT EXISTS cognitive_intuitions(id TEXT PRIMARY KEY,original_ref TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS cognitive_intuition_revisions(intuition_id TEXT NOT NULL,revision INTEGER NOT NULL,status TEXT NOT NULL,source_ref TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(intuition_id,revision));
    CREATE TABLE IF NOT EXISTS cognitive_index(memory_id TEXT PRIMARY KEY,category TEXT NOT NULL,visibility TEXT NOT NULL,source_ref TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS cognitive_terms(memory_id TEXT NOT NULL,term TEXT NOT NULL,PRIMARY KEY(memory_id,term));
    CREATE INDEX IF NOT EXISTS cognitive_term_lookup ON cognitive_terms(term,memory_id);
    CREATE TABLE IF NOT EXISTS cognitive_links(memory_id TEXT NOT NULL,intuition_id TEXT NOT NULL,relation TEXT NOT NULL,PRIMARY KEY(memory_id,intuition_id,relation));
    CREATE INDEX IF NOT EXISTS cognitive_link_lookup ON cognitive_links(intuition_id,memory_id);
  `);
  const run=(q,...p)=>db.prepare(q).run(...p);
  const get=(q,...p)=>db.prepare(q).get(...p);
  const all=(q,...p)=>db.prepare(q).all(...p);
  const tx=fn=>{db.exec('SAVEPOINT cognitive_write');try{const result=fn();db.exec('RELEASE cognitive_write');return result}catch(e){db.exec('ROLLBACK TO cognitive_write; RELEASE cognitive_write');throw e}};
  function recordIntuition({id,sourceRef,status='active',expectedRevision=0}){
    id=validId(id);sourceRef=validId(sourceRef);
    if(!states.has(status))throw Error('COGNITIVE_STATUS_INVALID');
    return tx(()=>{
      const previous=get('SELECT * FROM cognitive_intuition_revisions WHERE intuition_id=? ORDER BY revision DESC LIMIT 1',id);
      if((previous?.revision||0)!==expectedRevision)throw Error('COGNITIVE_REVISION_CONFLICT');
      if(!previous&&status!=='active')throw Error('COGNITIVE_INITIAL_STATUS_INVALID');
      run('INSERT OR IGNORE INTO cognitive_intuitions VALUES (?,?)',id,sourceRef);
      const revision=expectedRevision+1;
      run('INSERT INTO cognitive_intuition_revisions VALUES (?,?,?,?,?)',id,revision,status,sourceRef,new Date().toISOString());
      return {id,revision,status};
    });
  }
  function indexMemory({id,sourceRef,type,category=classifyMemory(type),visibility='local',keys=[],keywords=[],intuitionIds=[]}){
    id=validId(id);sourceRef=validId(sourceRef);
    if(!categories.has(category)||!['local','private'].includes(visibility))throw Error('COGNITIVE_CLASSIFICATION_INVALID');
    if(!Array.isArray(keys)||!Array.isArray(keywords)||!Array.isArray(intuitionIds))throw Error('COGNITIVE_LIST_INVALID');
    // Private material stays at its original source; do not copy private keywords to this plaintext index.
    const normalized=visibility==='private'?[]: [...new Set([...keys,...keywords].slice(0,128).flatMap(v=>[clean(v).toLowerCase(),...terms(v)]).filter(Boolean))].slice(0,256);
    return tx(()=>{
      const old=get('SELECT * FROM cognitive_index WHERE memory_id=?',id);
      if(old&&(old.visibility!==visibility||old.source_ref!==sourceRef))throw Error('COGNITIVE_IDENTITY_CONFLICT');
      for(const root of intuitionIds)if(!get('SELECT id FROM cognitive_intuitions WHERE id=?',validId(root)))throw Error('COGNITIVE_ROOT_UNKNOWN');
      run('INSERT INTO cognitive_index VALUES (?,?,?,?) ON CONFLICT(memory_id) DO UPDATE SET category=excluded.category',id,category,visibility,sourceRef);
      for(const term of normalized)run('INSERT OR IGNORE INTO cognitive_terms VALUES (?,?)',id,term);
      for(const root of intuitionIds)run('INSERT OR IGNORE INTO cognitive_links VALUES (?,?,?)',id,root,'relates_to');
      return {id,category,visibility,linked:IntuitionCount(id)};
    });
  }
  function IntuitionCount(id){return get('SELECT count(*) AS n FROM cognitive_links WHERE memory_id=?',id).n}
  function recall({query='',category=null,intuitionId=null,limit=20}={}){
    const tokens=[...new Set([clean(query).toLowerCase(),...terms(query)].filter(Boolean))].slice(0,32);
    if(category!==null&&!categories.has(category))throw Error('COGNITIVE_CATEGORY_INVALID');
    if(!tokens.length&&!intuitionId)return [];
    const cap=Math.min(100,Math.max(1,Math.trunc(Number(limit)||20)));
    const args=[];const score=tokens.length?`(SELECT count(*) FROM cognitive_terms t WHERE t.memory_id=i.memory_id AND t.term IN (${tokens.map(()=>'?').join(',')}))`:'0';
    args.push(...tokens);
    let where="i.visibility='local'";
    if(category){where+=' AND i.category=?';args.push(category)}
    if(intuitionId){where+=' AND EXISTS (SELECT 1 FROM cognitive_links l WHERE l.memory_id=i.memory_id AND l.intuition_id=?)';args.push(validId(intuitionId))}
    const rows=all(`SELECT * FROM (SELECT i.*, ${score} AS score FROM cognitive_index i WHERE ${where}) ${tokens.length?'WHERE score>0':''} ORDER BY score DESC,memory_id LIMIT ?`,...args,cap);
    return rows.map(row=>({...row,intuitions:all('SELECT l.intuition_id,r.revision,r.status,r.source_ref FROM cognitive_links l JOIN cognitive_intuition_revisions r ON r.intuition_id=l.intuition_id WHERE l.memory_id=? AND r.revision=(SELECT max(x.revision) FROM cognitive_intuition_revisions x WHERE x.intuition_id=l.intuition_id) ORDER BY l.intuition_id',row.memory_id)}));
  }
  function history(id){return {root:get('SELECT * FROM cognitive_intuitions WHERE id=?',validId(id))||null,revisions:all('SELECT * FROM cognitive_intuition_revisions WHERE intuition_id=? ORDER BY revision',id)}}
  return {recordIntuition,indexMemory,recall,history};
}
