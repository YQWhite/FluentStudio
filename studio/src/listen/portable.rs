use super::*;

pub(crate) fn validate(value:&V)->R<()>{
 let invalid="语音转写偏好无效";
 let prefs=&value["preferences"];
 if !value.as_object().is_some_and(|m|m.keys().all(|k|matches!(k.as_str(),"preferences"|"asr"))){return Err(invalid.into())}
 for (k,v) in prefs.as_object().ok_or(invalid)?{
 let valid=match k.as_str(){
 "retentionMinutes"=>v.as_u64().is_some_and(|n|n<=5256000),
 "recognition"=>v.is_null()||v.is_boolean(),
 "recognitionAdaptive"=>v.is_boolean(),
 "recognitionLanguage"=>matches!(s(v),"zh"|"en"|"auto"),
 "recognitionModel"=>matches!(s(v),"tiny"|"small"),
 "label"=>v.as_str().is_some_and(|t|t.chars().count()<=70),
 _=>false
 };if !valid{return Err(invalid.into())}
 }
 let asr=&value["asr"];
 if asr.is_null(){return Ok(())}
 if !asr["active"].is_boolean()||!asr["model"].is_string()||!asr.as_object().is_some_and(|m|m.keys().all(|k|matches!(k.as_str(),"provider"|"url"|"model"|"active"))){return Err(invalid.into())}
 let restored=recognition::portable_config(asr)?;
 if asr["url"]!=restored["url"]||asr["model"]!=restored["model"]{return Err(invalid.into())}
 Ok(())
}
impl Listen{
 pub(crate) fn portable(&self)->V{
 let state=lock(&self.inner);
 let asr=if state.config.is_object(){
 let v=&state.config;
 json!({"provider":v["provider"],"model":v["model"],"url":v["url"],"active":v["active"]==true})
 }else{V::Null};
 json!({"preferences":state.prefs,"asr":asr})
 }
 pub(crate) fn apply_portable(&self,value:&V)->R<()>{
 validate(value)?;
 let mut state=lock(&self.inner);
 let mut preferences=default_preferences();
 for(k,v)in value["preferences"].as_object().unwrap(){preferences[k]=v.clone()}
 let incoming=&value["asr"];
 let mut config=V::Null;
 if incoming.is_object(){
 config=recognition::portable_config(incoming)?;
 let (saved,_)=recognition::load(&self.profile.join("asr").join(format!("{}.bin",account(&state.owner))));
 if saved["url"]==config["url"]&&saved["provider"]==config["provider"]{
 config["key"]=saved["key"].clone();
 }
 }
 if config==state.config&&state.prefs==preferences{return Ok(())}
 let restart=state.config!=config||["recognition","recognitionAdaptive","recognitionLanguage","recognitionModel"].iter().any(|k|state.prefs[k]!=preferences[k]);
 state.store.save(&preferences)?;
 if config!=state.config {
  let path=self.profile.join("asr").join(format!("{}.bin",account(&state.owner)));
  if config.is_null(){if path.exists(){fs::remove_file(&path).map_err(err)?;}}
  else{let sealed=crate::native::protect("protect",config.to_string().as_bytes())?;atomic(&path,&sealed)?;}
 }
 state.config=config;
 state.prefs=preferences;
 state.revision+=1;
 if restart{self.recognize(&mut state)}
 Ok(())
 }
}
pub(crate) fn default_preferences()->V{
 json!({"recognition":null,"recognitionLanguage":"auto","recognitionAdaptive":true,"recognitionModel":"tiny","label":"DURING HALFTIME","retentionMinutes":120})
}
pub(crate) fn default_config()->V{json!({"preferences":default_preferences(),"asr":null})}

