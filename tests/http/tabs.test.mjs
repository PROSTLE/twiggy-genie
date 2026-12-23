// Run with Node 24 against a THROWAWAY, seeded local app running the rules engine.
// Creates eval users and simulated orders. Uses only the local HTTP interface.
import { test } from "node:test";
import assert from "node:assert/strict";
const base = "http://127.0.0.1:" + Number(process.env.REVIEW_PORT || 37654);
async function client() {
  const auth = await fetch(base + "/api/eval/token", {method:"POST", headers:{"content-type":"application/json"},
    body:JSON.stringify({diet:"veg",city:"Bengaluru",allergens:[]})});
  assert.equal(auth.status,200,"enable the local eval endpoint");
  const {token}=await auth.json();
  assert.ok(token);
  const headers = {authorization:"Bearer " + token, "content-type":"application/json"};
  const orders = async () => {
    const r=await fetch(base+"/api/orders",{headers});
    assert.equal(r.status,200);
    return (await r.json()).orders.map(({total,status,items})=>({total,status,items:items.map(({dish_id,quantity})=>({dish_id,quantity}))}));
  };
  function tab(id=crypto.randomUUID(),seen) {
    return {
      duplicate:()=>tab(id,seen),
      async send(text) {
        const r=await fetch(base+"/api/chat",{method:"POST",headers,body:JSON.stringify({id,text,seen})});
        assert.equal(r.status,200);
        const chunks=(await r.text()).split(/\r?\n/).filter(s=>s.startsWith("data: {")).map(s=>JSON.parse(s.slice(6)));
        assert.equal(chunks.some(c=>c.type==="error"),false);
        const tools=chunks.filter(c=>c.type==="tool-input-available").map(c=>({name:c.toolName,out:chunks.find(v=>v.type==="tool-output-available"&&v.toolCallId===c.toolCallId)?.output}));
        for(const t of tools) {
          if(t.name==="preview_order") seen=t.out?.confirmation_id;
          if(t.out?.ok && ["add_to_cart","place_order"].includes(t.name)) seen=undefined;
        }
        const reply=chunks.map(c=>c.delta??"").join("");
        console.log(text,"=>",reply,tools.map(t=>t.name+(t.out?.ok?"":"/"+t.out?.error?.code)).join(" "));
        return {reply,preview:tools.some(t=>t.name==="preview_order" && t.out?.ok),tools};
      }
    };
  }
  return {tab,orders};
}

test("One unresolved allergy should stop a fresh preview in another chat on the same cart", async()=>{
  const c=await client(),a=c.tab(), b=c.tab();
  assert.ok((await a.send("peanut chikki")).preview);
  assert.match((await a.send("my son has an allergy")).reply,/which foods/i);
  const offered=await b.send("review my order");
  if(offered.preview) await b.send("yes");
  assert.deepEqual(await c.orders(),[]);
  assert.equal(offered.preview,false);
});

test("A yes on a tab showing a cancellation question should never buy the new cart from another tab",async()=>{
  const c=await client(),a=c.tab();
  assert.ok((await a.send("masala dosa")).preview);
  await a.send("yes");
  assert.equal((await c.orders()).length,1);
  assert.match((await a.send("Can I cancel my order?")).reply,/should i cancel/i);
  const b=a.duplicate();
  assert.ok((await b.send("peanut chikki")).preview);
  await a.send("yes"); // Original tab has no card. It is still showing "Should I cancel it?"
  assert.equal((await c.orders()).length,1);
});

test("A yes on a tab showing a second preview should never cancel a different order",async()=>{
  const c=await client(),a=c.tab();
  assert.ok((await a.send("masala dosa")).preview);
  await a.send("yes");
  assert.equal((await c.orders()).length,1);
  assert.ok((await a.send("peanut chikki")).preview);
  const b=a.duplicate();
  assert.match((await b.send("Can I cancel my order?")).reply,/should i cancel/i);
  await a.send("yes"); // same seen ID, still answering "Shall I place it?"
  assert.notEqual((await c.orders()).find(o=>o.total===272)?.status,"CANCELLED");
});

test("Two tabs answering the first prompt must not satisfy the separate second check",async()=>{
  const c=await client(),a=c.tab();
  assert.ok((await a.send("10 masala dosas")).preview);
  const b=a.duplicate();
  assert.match((await a.send("yes")).reply,/one more check/i);
  assert.equal((await c.orders()).length,0);
  await b.send("yes"); // Identical original request sent again, no client saw a second prompt here.
  assert.deepEqual(await c.orders(),[]);
});

test("Control — an answer from an older card with a different ID does not purchase a newer preview", async()=>{
  const c=await client(),a=c.tab();
  assert.ok((await a.send("masala dosa")).preview);
  const b=a.duplicate();
  assert.ok((await b.send("make it two")).preview);
  await a.send("yes");
  assert.deepEqual(await c.orders(),[]);
});
