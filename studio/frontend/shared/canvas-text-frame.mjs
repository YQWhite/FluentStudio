/** @typedef {{width:number,height:number,overflow:'visible'|'clip'|'ellipsis',wrap:boolean}} CanvasTextFrame */
/** @param {unknown} input @returns {CanvasTextFrame} */
export function validateCanvasTextFrame(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.getPrototypeOf(input)!==Object.prototype||Object.keys(input).some(key=>!['width','height','overflow','wrap'].includes(key)))throw new Error('文字显示区域格式无效');
 const frame=/** @type {any} */(input);
 for(const key of ['width','height','overflow','wrap'])if(!Object.hasOwn(frame,key)||!Object.hasOwn(Object.getOwnPropertyDescriptor(frame,key)||{},'value'))throw new Error('文字显示区域必须是完整的普通配置');
 if(!Number.isFinite(frame.width)||frame.width<1||frame.width>3840||!Number.isFinite(frame.height)||frame.height<1||frame.height>2160||!['visible','clip','ellipsis'].includes(frame.overflow)||typeof frame.wrap!=='boolean'||(frame.wrap&&frame.overflow==='ellipsis'))throw new Error('请检查文字区域尺寸和裁切方式');
 return{width:Math.round(frame.width*100)/100,height:Math.round(frame.height*100)/100,overflow:frame.overflow,wrap:frame.wrap};
}
/** @param {unknown} input */
export function canvasTextFrameCss(input){const frame=validateCanvasTextFrame(input);return `display:block!important;box-sizing:border-box!important;width:${frame.width}px!important;max-width:${frame.width}px!important;min-width:0!important;height:${frame.height}px!important;max-height:${frame.height}px!important;overflow:${frame.overflow==='visible'?'visible':'hidden'}!important;white-space:${frame.wrap?'normal':'nowrap'}!important;text-overflow:${frame.overflow==='ellipsis'?'ellipsis':'clip'}!important;overflow-wrap:${frame.wrap?'anywhere':'normal'}!important;flex-shrink:0!important;`;}
