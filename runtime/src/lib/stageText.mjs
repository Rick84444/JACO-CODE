// Text formatting for the Operator Stage. It only splits strings into segments; the page turns every segment into a
// DOM text node, so nothing from a model, mission or tool is ever parsed as HTML.

// The Markdown a chat reply commonly carries: fenced code, **bold**, `code` and # headings. Anything else, and
// any marker without its pair, stays as written.
export function richSegments(value){
  const out=[];
  const push=(kind,text)=>{
    if(!text)return;
    const last=out[out.length-1];
    if(kind==='text'&&last?.kind==='text')last.text+=text;else out.push({kind,text});
  };
  const inline=text=>{
    const pattern=/\*\*([^*\n]+?)\*\*|`([^`\n]+)`|(?<=^|\n)#{1,6} +([^\n]+)/g;
    let at=0;
    for(const m of text.matchAll(pattern)){
      push('text',text.slice(at,m.index));
      if(m[2]!==undefined)push('code',m[2]);else push('strong',m[1]??m[3]);
      at=m.index+m[0].length;
    }
    push('text',text.slice(at));
  };
  const source=String(value??''),fence=/(?:^|\n)```[\w+-]*\n([\s\S]*?)\n```(?:\n|$)/g;
  let at=0;
  for(const m of source.matchAll(fence)){
    // The block is shown on its own lines, so the line breaks around the fence belong to it.
    inline(source.slice(at,m.index)+(m.index>at?'\n':''));
    push('block',m[1]);at=m.index+m[0].length;
  }
  inline(source.slice(at));
  return out;
}

// One activity line: a provider's JSON error is reduced to its message, the "models/" prefix is dropped so a model
// reads the same everywhere, and a long line is cut between words.
export function readableEvent(value,max=200){
  let text=String(value??'').replace(/\s+/g,' ').trim().replace(/\/models\//g,'/');
  const brace=text.indexOf('{'),message=brace<0?null:/"message"\s*:\s*"((?:\\.|[^"\\])*)("?)/.exec(text.slice(brace));
  let cut=false;
  if(message){
    const head=text.slice(0,brace).replace(/[\s:]+$/,'');
    text=(head?head+': ':'')+message[1].replace(/\\n/g,' ').replace(/\\(.)/g,'$1').trim();
    cut=!message[2];
  }
  if(text.length<=max&&!cut)return text;
  if(text.length>=max){
    const kept=text.slice(0,max-1),space=kept.lastIndexOf(' ');
    text=space>max/2?kept.slice(0,space):kept;
  }
  return text.replace(/[\s.,;:]+$/,'')+'…';
}

// Terminal colouring: the line split into tokens for the glass panels.
const TOKENS=[
  ['url',/https?:\/\/[^\s)]+/y],
  ['str',/"[^"]*"|(?<![\p{L}\p{N}])'[^']*'|`[^`]*`/uy],
  ['good',/\b(?:ok|done|completed?|verified|success(?:ful)?|passed|ready|klar)\b/iy],
  ['bad',/\b(?:fail(?:ed|ure)?|error|blocked|refused|denied|timeout|unhealthy)\b/iy],
  ['flag',/(?<![\w.:-])--?[A-Za-z][\w-]*/y],
  ['keyword',/\b(?:const|let|class|return|async|await|import|export|function|interface|type|true|false|null|undefined|new|if|else|def|fn|use)\b/y],
  // File names, dotted paths and model names such as qwen2.5:1.5b-instruct-q4_0 stay one token.
  ['ident',/\b[A-Za-z_][\w-]*(?:[.:/][\w-]+)+/y],
  ['num',/\b\d+(?:\.\d+)?(?:ms|s|%|MB|KB)?\b/y],
  ['prompt',/^[>$❯]/y],
];
export function colourTokens(value){
  const text=String(value??''),out=[];
  let i=0,plain='';
  const flush=()=>{if(plain){out.push({kind:'text',text:plain});plain='';}};
  while(i<text.length){
    let hit=null;
    for(const [kind,re] of TOKENS){re.lastIndex=i;const m=re.exec(text);if(m&&m[0]){hit={kind,text:m[0]};break;}}
    if(!hit){plain+=text[i++];continue;}
    flush();out.push(hit);i+=hit.text.length;
  }
  flush();
  return out;
}
export function repeatLabel(count){return count>1?'×'+count:'';}
