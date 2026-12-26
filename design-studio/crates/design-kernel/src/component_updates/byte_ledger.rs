//! Exact canonical JSON accounting owned by one resident component receipt.
//! This optional cache never changes admission: large ledgers use the original
//! full counter. Updates are staged until document validation/publication wins.
use crate::{editing, scene::Document};
use std::collections::{BTreeMap, BTreeSet};

const MAX_LEDGER_BYTES: usize = 16 * 1024 * 1024;
/// Resident bytes charged per entry: a `String` header and an `Entry` take
/// 40 bytes of a B-tree slot. A node keeps at least five of its eleven slots
/// and takes at most 552 bytes, so a slot costs at most 110 bytes, and the
/// id's own heap allocation takes at least 16 bytes.
const LEDGER_ENTRY_BYTES: usize = 128;
#[derive(Clone, Copy)]
struct Entry { key: usize, value: usize }
pub(super) struct Ledger { entries: BTreeMap<String, Entry>, bytes: usize, pages_bytes: usize, storage:usize }
pub(super) struct Update { entries: Vec<(String, Option<Entry>)>, bytes: usize, pages_bytes: usize, storage:usize }
impl Update { pub(super) fn bytes(&self)->usize {self.bytes} }
fn commas(count: usize) -> usize { count.saturating_sub(1) }
fn overflow() -> String { "DOCUMENT_RESOURCE_LIMIT: serialized byte accounting overflow".into() }
fn value_size<T: serde::Serialize>(value: &T,limit:usize) -> Result<usize, String> {
    editing::count_json_bytes(value, limit)
        .map_err(|e| format!("document_budget: {e}"))
}
/// Conservative cache estimate, not a source/node admission ceiling. An
/// estimate past `budget` (or one that overflows) declines the cache, which
/// leaves the existing full budget path in place.
fn storage_estimate(doc: &Document, budget: usize) -> Option<usize> {
    doc.nodes.keys().try_fold(0usize,|sum,id|sum.checked_add(id.len())?.checked_add(LEDGER_ENTRY_BYTES))
        .filter(|bytes|*bytes<=budget)
}
impl Ledger {
    pub(super) fn new(doc: &Document) -> Result<Option<Self>, String> {
        let Some(storage)=storage_estimate(doc,MAX_LEDGER_BYTES) else { return Ok(None) };
        // The document serializer includes the empty map's braces. Measure
        // its contents once, with exactly the same escaping as patch updates.
        let mut bytes = crate::components::header_size(doc)?
            .checked_add(commas(doc.nodes.len())).ok_or_else(overflow)?;
        let pages_bytes=editing::serialized_size(&doc.pages).map_err(|e|e.to_string())?;
        let mut entries=BTreeMap::new();
        for (id,node) in &doc.nodes {
            let key = editing::serialized_size(id).map_err(|e| e.to_string())?
                .checked_add(1).ok_or_else(overflow)?;
            let value = editing::serialized_size(node).map_err(|e| e.to_string())?;
            bytes = bytes.checked_add(key).and_then(|n| n.checked_add(value)).ok_or_else(overflow)?;
            entries.insert(id.clone(), Entry { key, value });
        }
        Ok(Some(Self { entries, bytes, pages_bytes, storage }))
    }
    /// The caller owns a validated scoped plan: fields (except `pages` when
    /// `pages_changed` is true) and all nodes outside `affected` are unchanged.
    /// Count every affected node, including signed zero changes that ordinary
    /// PartialEq would treat as equal.
    pub(super) fn prepare(&self, doc: &Document, affected: &BTreeSet<String>) -> Result<Update, String> {
        self.prepare_with_pages(doc, affected, false)
    }
    pub(super) fn prepare_with_pages(&self, doc: &Document, affected: &BTreeSet<String>, pages_changed: bool) -> Result<Update, String> {
        self.prepare_with_limit(doc, affected, pages_changed, crate::capacity::document_byte_limit())
    }
    fn prepare_with_limit(&self,doc:&Document,affected:&BTreeSet<String>,pages_changed:bool,limit:usize)->Result<Update,String>{
        let mut bytes=self.bytes.checked_sub(commas(self.entries.len())).ok_or_else(overflow)?;
        let pages_bytes = if pages_changed {
            let next_pages = value_size(&doc.pages, limit)?;
            bytes = bytes.checked_sub(self.pages_bytes).and_then(|n| n.checked_add(next_pages)).ok_or_else(overflow)?;
            next_pages
        } else {
            self.pages_bytes
        };
        let mut count=self.entries.len();let mut storage=self.storage;let mut entries=Vec::with_capacity(affected.len());
        for id in affected {
            let old=self.entries.get(id);
            if let Some(old)=old { bytes=bytes.checked_sub(old.key).and_then(|n|n.checked_sub(old.value)).ok_or_else(overflow)?;count=count.checked_sub(1).ok_or_else(overflow)?;storage=storage.checked_sub(id.len()).and_then(|n|n.checked_sub(LEDGER_ENTRY_BYTES)).ok_or_else(overflow)?; }
            let next=doc.nodes.get(id).map(|node| -> Result<Entry,String> {
                Ok(Entry { key:match old {Some(old)=>old.key,None=>value_size(id,limit)?.checked_add(1).ok_or_else(overflow)?},value:value_size(node,limit)? })
            }).transpose()?;
            if let Some(next)=next {bytes=bytes.checked_add(next.key).and_then(|n|n.checked_add(next.value)).ok_or_else(overflow)?;count=count.checked_add(1).ok_or_else(overflow)?;storage=storage.checked_add(id.len()).and_then(|n|n.checked_add(LEDGER_ENTRY_BYTES)).ok_or_else(overflow)?;}
            entries.push((id.clone(),next));
        }
        if count!=doc.nodes.len() {return Err(crate::error_codes::DERIVED_STATE_STALE.into());}
        bytes=bytes.checked_add(commas(count)).ok_or_else(overflow)?;
        if bytes>limit{return Err(format!("{}: serialized document exceeds its exact byte allowance", crate::error_codes::DOCUMENT_RESOURCE_LIMIT));}
        crate::capacity::check_document_bytes(bytes)?;
        Ok(Update { entries,bytes,pages_bytes,storage })
    }
    pub(super) fn commit(&mut self, update:Update) -> bool {
        if update.storage>MAX_LEDGER_BYTES{return false;}
        for (id,entry) in update.entries {if let Some(entry)=entry {self.entries.insert(id,entry);}else{self.entries.remove(&id);}}
        self.bytes=update.bytes;self.pages_bytes=update.pages_bytes;self.storage=update.storage;true
    }
    pub(super) fn bytes(&self) -> usize { self.bytes }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_lengths_survive_escaped_keys_signed_zero_insert_remove_and_empty_maps() {
        let mut doc:Document=serde_json::from_value(serde_json::json!({"schemaVersion":16,"id":"d","name":"ledger","pages":[{"id":"p","name":"p","children":[],"background":"#fff"}],"nodes":{}})).unwrap();
        let id="中文\"\\😀".to_owned();let mut node=crate::facet::sample_node(&id,"rectangle");
        node.name="\n\tquoted \" label".into();node.transform.0[4]=-0.;doc.nodes.insert(id.clone(),node);
        let mut ledger=Ledger::new(&doc).unwrap().unwrap();
        assert_eq!(ledger.bytes(),serde_json::to_vec(&doc).unwrap().len());
        for round in 0..5 {
            doc.nodes.get_mut(&id).unwrap().transform.0[4]=[0.,1e-20,1e7,-0.,123456.75][round];
            if round==1{let mut n=doc.nodes[&id].clone();n.id="second".into();doc.nodes.insert(n.id.clone(),n);}
            if round==3{doc.nodes.remove("second");}
            let update=ledger.prepare(&doc,&BTreeSet::from([id.clone(),"second".into()])).unwrap();
            assert!(ledger.commit(update));assert_eq!(ledger.bytes(),serde_json::to_vec(&doc).unwrap().len());
        }
        doc.nodes.clear();assert!(ledger.commit(ledger.prepare(&doc,&BTreeSet::from([id])).unwrap()));
        assert_eq!(ledger.bytes(),serde_json::to_vec(&doc).unwrap().len());
    }
    #[test]
    fn exact_limit_rejects_one_byte_more_without_changing_the_receipt_ledger(){
        let mut doc:Document=serde_json::from_value(serde_json::json!({"schemaVersion":16,"id":"d","name":"ledger","pages":[{"id":"p","name":"p","children":["a"],"background":"#fff"}],"nodes":{"a":{"id":"a","kind":"rectangle","width":10,"height":10}}})).unwrap();
        let ledger=Ledger::new(&doc).unwrap().unwrap();let before=ledger.bytes();
        doc.nodes.get_mut("a").unwrap().name="escaped \" 中文 😀".into();
        let expected=serde_json::to_vec(&doc).unwrap().len();let ids=BTreeSet::from(["a".into()]);
        assert_eq!(ledger.prepare_with_limit(&doc,&ids,false,expected).unwrap().bytes(),expected);
        assert!(ledger.prepare_with_limit(&doc,&ids,false,expected-1).err().unwrap().contains("DOCUMENT_RESOURCE_LIMIT"));
        assert_eq!(ledger.bytes(),before);
    }
    #[test]
    fn page_children_reparent_tracks_exact_serialized_bytes() {
        let mut doc:Document=serde_json::from_value(serde_json::json!({"schemaVersion":16,"id":"d","name":"ledger","pages":[{"id":"p","name":"p","children":["frame"],"background":"#fff"}],"nodes":{"frame":{"id":"frame","kind":"frame","width":100,"height":100,"children":["child"]},"child":{"id":"child","kind":"rectangle","width":10,"height":10}}})).unwrap();
        let mut ledger=Ledger::new(&doc).unwrap().unwrap();
        assert_eq!(ledger.bytes(),serde_json::to_vec(&doc).unwrap().len());
        doc.nodes.get_mut("frame").unwrap().children.clear();
        doc.pages[0].children.push("child".into());
        let update=ledger.prepare_with_pages(&doc,&BTreeSet::from(["frame".into(),"child".into()]),true).unwrap();
        assert!(ledger.commit(update));
        assert_eq!(ledger.bytes(),serde_json::to_vec(&doc).unwrap().len());
    }
    fn sample(id: &str) -> crate::scene::Node { crate::facet::sample_node(id,"rectangle") }
    #[test]
    fn storage_estimate_charges_the_id_and_one_entry_per_node_within_the_budget(){
        let mut doc:Document=serde_json::from_value(serde_json::json!({"schemaVersion":16,"id":"d","name":"ledger","pages":[{"id":"p","name":"p","children":[],"background":"#fff"}],"nodes":{}})).unwrap();
        assert_eq!(storage_estimate(&doc,0),Some(0));
        doc.nodes.insert("a".to_owned(),sample("a"));
        let one=1+LEDGER_ENTRY_BYTES;
        assert_eq!(storage_estimate(&doc,one),Some(one));
        assert_eq!(storage_estimate(&doc,one-1),None);
        doc.nodes.insert("bb".to_owned(),sample("bb"));
        let both=one+2+LEDGER_ENTRY_BYTES;
        assert_eq!(storage_estimate(&doc,both),Some(both));
        assert_eq!(storage_estimate(&doc,both-1),None);
    }
    #[test]
    fn large_documents_keep_exact_incremental_accounting_within_the_budget(){
        // 70,000 ids of 11 bytes: the former 256-byte charge came to about
        // 17.8 MiB and declined the ledger, so every scoped update counted the
        // whole document. The 128-byte charge is about 9.3 MiB and admits it.
        const FORMER_ENTRY_BYTES:usize=256;
        const COUNT:usize=70_000;
        assert!(COUNT*(11+FORMER_ENTRY_BYTES)>MAX_LEDGER_BYTES);
        assert!(COUNT*(11+LEDGER_ENTRY_BYTES)<=MAX_LEDGER_BYTES);
        let mut doc:Document=serde_json::from_value(serde_json::json!({"schemaVersion":16,"id":"d","name":"ledger","pages":[{"id":"p","name":"p","children":[],"background":"#fff"}],"nodes":{}})).unwrap();
        for i in 0..COUNT { let id=format!("node-{i:06}");doc.nodes.insert(id.clone(),sample(&id)); }
        let mut ledger=Ledger::new(&doc).unwrap().expect("within the ledger budget");
        assert_eq!(ledger.bytes(),serde_json::to_vec(&doc).unwrap().len());
        let id="node-042000";
        doc.nodes.get_mut(id).unwrap().name="edited \" 中文 😀".into();
        assert!(ledger.commit(ledger.prepare(&doc,&BTreeSet::from([id.to_owned()])).unwrap()));
        assert_eq!(ledger.bytes(),serde_json::to_vec(&doc).unwrap().len());
        doc.nodes.remove(id);
        let added="node-999999";
        doc.nodes.insert(added.to_owned(),sample(added));
        assert!(ledger.commit(ledger.prepare(&doc,&BTreeSet::from([id.to_owned(),added.to_owned()])).unwrap()));
        assert_eq!(ledger.bytes(),serde_json::to_vec(&doc).unwrap().len());
    }
}
