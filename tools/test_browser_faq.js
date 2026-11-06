'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../static/Code/Workspaces/Cinter/Cinter.js'), 'utf8');
const faq = {
  schema: 'cinterforge.faq.browser.v1',
  entries: [
    {id:'games', questions:['how do i play interactive fiction', 'where are games'],
      answer:'Open a licensed game in Cinter mode.', link:'/products/cinterforge-desktop/'},
    {id:'forge', questions:['what is forge', 'how do i create experience cards'],
      answer:'Forge uses available Experience card templates.', link:'/products/cinterforge-desktop/'}
  ]
};
function makeStorage() {
  const values = new Map();
  return {
    get length(){ return values.size; },
    key(i){return [...values.keys()][i] || null;},
    getItem(k){return values.has(k) ? values.get(k) : null;},
    setItem(k,v){values.set(k,String(v));},
    removeItem(k){values.delete(k);}
  };
}

async function main(){
  let calls = [];
  const input = {value:'',disabled:false};
  const storage = makeStorage();
  const context = {
    window: {location:{pathname:'/websites/dev/index.html'},localStorage:storage},
    document: {getElementById(id){ return id === 'cinter-input' ? input : null; }},
    fetch: async (url, options) => {calls.push(url);assert.equal(url,'/websites/dev/cinter/faq.json');return {ok:true,json:async()=>faq};},
    console, URLSearchParams, setTimeout, clearTimeout,
    Math, Date,
  };
  vm.createContext(context);
  vm.runInContext(source,context, {filename:'Cinter.js'});
  const workspace = new context.CinterWorkspace();
  workspace.EscapeHtml = value => String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  workspace.messages=[];
  workspace.AppendMessage = function(role,html,options){this.messages.push({role,html,meta:options?.meta||''});};
  workspace.RenderMessages = ()=>{};
  workspace.gCinter = {UpdateStatus() {}};
  workspace.PostMultipartStream = ()=>{throw new Error('Web FAQ must never reach model streaming');};
  workspace.EnsureGenerativeModelsManifest=()=>{throw new Error('No models installed');};
  workspace.RefreshConversationCards=()=>{};
  assert.equal(workspace.IsBrowserFAQ(),true);
  assert.equal(workspace.BrowserFAQAnswer('where are games',faq.entries).id,'games');
  assert.equal(workspace.BrowserFAQAnswer('unrelated question',faq.entries),null);
  input.value='how do i play interactive fiction';
  await workspace.SendMessage();
  assert.equal(calls.length,1);
  assert.equal(workspace.messages[0].role,'user');
  assert.match(workspace.messages[1].html,/Open a licensed game/);
  const cards=workspace.BrowserFAQListCards();
  assert.equal(cards.length,1);
  assert.equal(cards[0].card_type,'CONV');
  assert.equal(cards[0].messages.length,2);
  const uci=cards[0].uci;
  // Reopen the same card from a new browser workspace without an API request.
  const another = new context.CinterWorkspace();
  another.EscapeHtml=workspace.EscapeHtml;
  another.AppendMessage=workspace.AppendMessage;
  another.RenderMessages=()=>{};
  another.gCinter={UpdateStatus(){}};
  another.BrowserFAQOpenCard(uci);
  assert.equal(another.messages.length,2);
  assert.match(another.messages[1].html,/Open a licensed game/);
  assert.equal(another.currentConversationUCI,uci);
  // Unanswered questions never get a speculative AI reply.
  input.value='tell me who wins tomorrow';
  await workspace.SendMessage();
  assert.equal(calls.length,1,'FAQ fetch should be cached');
  assert.match(workspace.messages.at(-1).html,/do not have a verified FAQ answer/);
  assert.equal(workspace.BrowserFAQListCards().length,1);
  assert.equal(workspace.BrowserFAQListCards()[0].messages.length,4);
  // Start a distinct conversation, don't overwrite the first.
  workspace._browserFAQUCI='';workspace._browserFAQTurns=[];workspace._browserFAQCardPath='';workspace._browserFAQCreatedAt='';
  input.value='what is forge';
  await workspace.SendMessage();
  assert.equal(workspace.BrowserFAQListCards().length,2);
  // Browser quota errors must be displayed; no false saved claim.
  storage.setItem=()=>{throw new Error('QuotaExceededError');};
  input.value='where are games';
  await workspace.SendMessage();
  assert.match(workspace.messages.at(-1).html,/could not be saved/);
  // Native CFOS must continue using its existing server/bridge code path.
  context.window.CinterForgeNativeIF=true;
  assert.equal(workspace.IsBrowserFAQ(),false);
  console.log('Browser FAQ: local answers, no AI, CONV save/reopen, unknown fallback, quota handling, native gate PASS');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
