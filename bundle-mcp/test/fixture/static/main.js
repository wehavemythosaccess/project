!function(){var r={};r.p="/";r.u=function(e){return"static/chunks/"+e+"."+{42:"a1b2c3d4",77:"deadbeef"}[e]+".js"};
var n=axios.create({baseURL:"https://api.shop.test/v2"});
function o(e){return fetch("/api/users/".concat(encodeURIComponent(e.userId),"?expand=").concat(e.expand),{method:"GET"}).then(function(t){return t.json()})}
function i(e,t){return fetch("/api/users/".concat(e,"/notes"),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({title:t.title,text:t.text})})}
function a(e){return n.delete("/api/users/"+e.id)}
function s(e){var t=new XMLHttpRequest;t.open("PUT","/api/settings/"+e);t.send()}
var c={router:[{path:"/users/:id"},{path:"/about"}],logo:"/static/logo.svg",docs:"https://reactjs.org/link/foo"};
function q(e){return fetch("/api/pricing"+e.qs)}eval("function d(e){return fetch(\"/api/dev/\"+e,{method:\"PATCH\"})}");window.app={q:q,o:o,i:i,a:a,s:s,c:c}}();
