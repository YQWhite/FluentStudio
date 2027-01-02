use super::*;
use crate::config::public_url;
pub(crate) fn default_configuration()->V{json!({"source":source::clean(&V::Null).unwrap_or_default(),"result":push::validate(true,&V::Null).unwrap_or_default(),"realtime":push::validate(false,&V::Null).unwrap_or_default()})}
fn endpoints(k:&str)->&'static [&'static str]{
 match k{"source"=>&["/url","/avatarJsonUrl"],"result"=>&["/url"],"realtime"=>&["/gsi/url","/kills/url"],_=>&[]}
}
fn clean(k:&str,v:&V)->R{
 match k{"source"=>source::clean(v),"result"|"realtime"=>push::validate(k=="result",v),_=>Err("未知的比赛接口配置".into())}
}
fn public(k:&str,config:&V)->V{
 let mut v=config.clone();remove(&mut v,"token");
 for path in endpoints(k){if let Some(x)=v.pointer_mut(path){*x=json!(public_url(s(x)))}}
 v
}
pub(crate) fn validate(v:&V)->R<()>{
 let fields=v.as_object().ok_or("比赛接口配置无效")?;
 for (k,entry)in fields{
 check!(!endpoints(k).is_empty()&&entry.get("token").is_none()&&entry==&public(k,entry),"比赛接口不得包含密钥");
 clean(k,entry)?;
 }
 Ok(())
}
fn restore(k:&str,v:&V,local:&V)->R{
 let mut next=clean(k,v)?;
 // Keep credentials tied to the matching locally configured destination(s).
 // The remote document cannot pick a new service for an existing credential.
 let same=public(k,local);
 if endpoints(k).iter().all(|p|same.pointer(p)==next.pointer(p)){
     next["token"]=local["token"].clone();
     for p in endpoints(k){if let (Some(dst),Some(src))=(next.pointer_mut(p),local.pointer(p)){*dst=src.clone()}}
 }
 Ok(next)
}
fn configs(st:&State)->[(&'static str,&V);3]{
 [("source",&st.source.config),("result",&st.push.result.config),("realtime",&st.push.realtime.config)]
}
impl Feeds{
 pub(crate) fn portable(&self)->V{
 let st=lock(&self.0);let mut out=json!({});
 for(k,c)in configs(&st){out[k]=public(k,c)}
 out
 }
 pub(crate) fn apply_portable(&self,v:&V)->R<()>{
 if v.is_null(){return Ok(())}
 validate(v)?;
 let mut st=lock(&self.0);
 for k in ["source","result","realtime"]{
 let Some(incoming)=v.get(k)else{continue};
 let (path,current)=match k{
 "source"=>(st.source.file.clone(),&st.source.config),
 "result"=>(st.push.result.dir.join("config.json"),&st.push.result.config),
 _=>(st.push.realtime.dir.join("config.json"),&st.push.realtime.config)
 };
 let disk=read(&path);
 let local=clean(k,&disk).unwrap_or_else(|_|current.clone());
 let next=restore(k,incoming,&local)?;
 if *current==next{continue}
 if k=="source"{st.source.cancel();st.source.config=next}
 else{st.push.replace_portable(k=="result",next)}
 }
 Ok(())
 }
 pub(crate) fn has_legacy(&self)->bool{
 let st=lock(&self.0);st.source.file.is_file()||st.push.result.dir.join("config.json").is_file()||st.push.realtime.dir.join("config.json").is_file()
 }
}
#[cfg(test)]
mod tests{
 use super::*;
 #[test]fn secret_endpoints(){
 let local=source::clean(&json!({"url":"https://host.invalid/{matchId}?token=local-only&time={date}","token":"A-private","matchId":"A","enabled":true})).unwrap();
 let mut public=public("source",&local);
 assert_eq!(public["url"],"https://host.invalid/{matchId}?time={date}");
 assert!(public.get("token").is_none());
 public["matchId"]=json!("B");
 let applied=restore("source",&public,&local).unwrap();
 assert_eq!(applied["url"],local["url"]);assert_eq!(applied["token"],"A-private");
 public["url"]=json!("https://other.invalid/{matchId}");
 assert_eq!(restore("source",&public,&local).unwrap()["token"],"");
 assert!(validate(&json!({"source":local})).is_err())
 }
}

