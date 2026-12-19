import test from 'node:test';
import assert from 'node:assert/strict';
import {desktopIdeRoute} from '../../runtime/operator-stage/assets.mjs';

test('local IDE document opens in Desktop and its iframe remains on the same origin',()=>{
 const req={hostname:'127.0.0.1',headers:{'sec-fetch-dest':'document'},originalUrl:'/ide?view=code'};
 assert.equal(desktopIdeRoute(req,true,'ide.example.test'),'/?desktopIde=%3Fview%3Dcode');
 assert.equal(desktopIdeRoute({...req,headers:{'sec-fetch-dest':'iframe'}},true,'ide.example.test'),null);
 assert.equal(desktopIdeRoute({...req,ideSession:true},true,'ide.example.test'),null);
 assert.equal(desktopIdeRoute(req,false,'ide.example.test'),null);
});
