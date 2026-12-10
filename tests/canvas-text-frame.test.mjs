import test from 'node:test';import assert from 'node:assert/strict';
import {validateCanvasTextFrame,canvasTextFrameCss} from '../shared/canvas-text-frame.mjs';
import {validateCanvas,canvasCss,canvasDefaults} from '../shared/canvas-layout.mjs';
import {createCanvasElement} from '../shared/canvas-elements.mjs';
const frame={width:120,height:24,overflow:'clip',wrap:false};
test('text display region has bounded numeric dimensions and explicit single-line ellipsis semantics',()=>{
 assert.deepEqual(validateCanvasTextFrame(frame),frame);assert.deepEqual(validateCanvasTextFrame({...frame,overflow:'ellipsis'}),{...frame,overflow:'ellipsis'});
 assert.equal(validateCanvasTextFrame({...frame,overflow:'visible'}).overflow,'visible');
 for(const patch of [{width:0},{height:Infinity},{width:'120'},{height:2161},{overflow:'invalid'},{wrap:1},{overflow:'ellipsis',wrap:true},{css:'url(https://example.com)'}])assert.throws(()=>validateCanvasTextFrame({...frame,...patch}));
 let calls=0;assert.throws(()=>validateCanvasTextFrame({...frame,get width(){calls++;return 120;}}));assert.equal(calls,0);
 assert.match(canvasTextFrameCss(frame),/overflow:hidden!important/);assert.match(canvasTextFrameCss({...frame,overflow:'ellipsis'}),/text-overflow:ellipsis!important/);assert.match(canvasTextFrameCss({...frame,wrap:true}),/white-space:normal!important/);
});
test('stock player name and bound custom text retain clip frames through canvas validation and CSS generation',()=>{
 const base=structuredClone(canvasDefaults);const element=createCanvasElement('setting',{id:'custom_clip',settingPath:'stage'});base.elements=[element];base.nodes={'rosterLeft.player1.name':{frame},custom_clip:{frame:{...frame,overflow:'ellipsis'},x:.5,y:.4}};
 const canvas=validateCanvas(base);assert.deepEqual(canvas.nodes.custom_clip.frame,{...frame,overflow:'ellipsis'});assert.match(canvasCss(canvas),/width:120px!important/);
 const removed=validateCanvas({...canvas,nodes:{...canvas.nodes,custom_clip:{...canvas.nodes.custom_clip,frame:undefined}}});assert.equal(Object.hasOwn(removed.nodes.custom_clip,'frame'),false);assert.deepEqual(removed.elements,canvas.elements);
});
