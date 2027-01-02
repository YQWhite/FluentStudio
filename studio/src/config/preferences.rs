//! Portable client settings. Each operation replaces one complete appearance or a
//! single tool panel setting. Omitted values are distinct from explicit resets.
use super::*;
use validate::{color,range};
fn only(v:&V,allowed:&[&str])->bool{
 v.as_object().is_some_and(|o|o.keys().all(|key|allowed.contains(&key.as_str())))
}
fn surface_mode(v:&V)->bool{matches!(s(v),"clear"|"soft"|"frosted")}
fn palette(k:&str)->bool{matches!(k,"default-dark"|"default-light"|"christmas-dark"|"christmas-light")}
fn appearance(v:&V)->bool{
 if !only(v,&["theme","mode","accents","backgroundImage","backgroundBrightness","backgroundBlur","backgroundBlurMode","backgroundShade","holidayDecor","surfaces"]){return false}
 v.as_object().unwrap().iter().all(|(key,x)|match key.as_str(){
 "theme"=>matches!(s(x),"default"|"christmas"),
 "mode"=>matches!(s(x),"dark"|"light"),
 "backgroundImage"=>x=="",
 "backgroundBrightness"=>range(x,35.,145.),
 "backgroundBlur"=>range(x,0.,24.),
 "backgroundBlurMode"=>surface_mode(x),
 "backgroundShade"=>range(x,0.,80.),
 "holidayDecor"=>x.is_boolean(),
 "accents"=>x.as_object().is_some_and(|m|m.iter().all(|(k,c)|palette(k)&&color(c))),
 "surfaces"=>x.as_object().is_some_and(|m|m.iter().all(|(k,groups)|palette(k)&&only(groups,&["navigation","controls"])&&groups.as_object().unwrap().values().all(|g|only(g,&["color","opacity","blur","blurMode"])&&color(&g["color"])&&range(&g["opacity"],0.,100.)&&range(&g["blur"],0.,40.)&&surface_mode(&g["blurMode"])))),
 _=>false
 })
}
pub(crate) fn validate(v:&V)->R<()>{
 check!(v["version"]==1&&only(v,&["version","appearance","sidebarCollapsed","toolModes","toolPositions","language","chatDuration"]),"客户端偏好字段或版本无效");
 for (k,x)in v.as_object().unwrap(){
 let ok=match k.as_str(){
 "version"=>true,
 "appearance"=>appearance(x),
 "sidebarCollapsed"=>x.is_boolean(),
 "toolModes"=>only(x,&["tools","inspector"])&&x.as_object().unwrap().values().all(|m|matches!(s(m),"docked"|"floating"|"detached")),
 "toolPositions"=>only(x,&["tools","inspector"])&&x.as_object().unwrap().values().all(|p|only(p,&["x","y","height"])&&range(&p["x"],0.,1.)&&range(&p["y"],0.,1.)&&range(&p["height"],0.1,1.)),
 "language"=>matches!(s(x),"system"|"zh-CN"|"zh-TW"|"en-US"|"ja-JP"|"ko-KR"|"ru-RU"),
 "chatDuration"=>x.as_u64().is_some_and(|n|n==0||(3..=60).contains(&n)),
 _=>false
 };
 check!(ok,format!("客户端偏好 {k} 无效"))
 }
 Ok(())
}
impl Store{
 pub fn preferences(&self)->V{
 self.extras.get("clientPreferences").cloned().unwrap_or_else(||json!({"version":1}))
 }
 pub fn patch_preferences(&mut self,patch:&V)->R{
 self.writable()?;
 tree(patch,0)?;
 check!(only(patch,&["version","appearance","sidebarCollapsed","toolModes","toolPositions","language","chatDuration"]),"不支持的客户端偏好字段");
 let mut value=self.preferences();
 for (k,x)in patch.as_object().unwrap(){
 if x.is_null(){remove(&mut value,k);continue}
 if k=="toolModes"||k=="toolPositions"{
 check!(only(x,&["tools","inspector"]),"工具面板偏好无效");
 if !value[k].is_object(){value[k]=json!({})}
 for (id,mode)in x.as_object().unwrap(){if mode.is_null(){remove(&mut value[k],id);}else{value[k][id]=mode.clone()}}
 }else{value[k]=x.clone()}
 }
 validate(&value)?;
 if value!=self.extras["clientPreferences"]{self.set_extra("clientPreferences",value.clone())?}
 Ok(value)
 }
}

