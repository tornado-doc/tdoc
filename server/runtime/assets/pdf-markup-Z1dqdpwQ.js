const X=50,C=1945600,G=[{dpi:110,quality:72},{dpi:96,quality:62},{dpi:84,quality:55},{dpi:72,quality:48},{dpi:60,quality:42}];class U extends Error{constructor(n,i){super(n),this.name="PdfImportError",this.code=i||"import_failed"}}function E(e){return String(e).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}function L(e){let n=0;for(const i of e)i===" "?n+=.28:/[ilIjtf.,;:'!|()[\]]/.test(i)?n+=.3:/[mwMW]/.test(i)?n+=.86:/[A-Z0-9%&@#]/.test(i)?n+=.66:n+=.54;return n}const M=e=>`${(Math.round(e*1e3)/1e3).toString()}%`,A=e=>`${(Math.round(e*1e3)/1e3).toString()}cqw`,d=(e,n=0)=>Number.isFinite(e)?e:n;function Y(e,n,i){const s=d(n.width)>0?n.width:612,a=d(n.height)>0?n.height:792,h=n.lines.map(c=>{const m=Math.max(1,d(c.y1)-d(c.y0)),g=Math.max(1,d(c.x1)-d(c.x0)),y=Math.min(m,g/Math.max(.5,L(c.text)));return`<span style="${`left:${M(d(c.x0)/s*100)};top:${M(d(c.y0)/a*100)};width:${M(g/s*100)};height:${M(m/a*100)};line-height:${A(m/s*100)};font-size:${A(y/s*100)}`}">${E(c.text)}</span><br>`});return`<section id="pdf-page-${e}" class="tdoc-pdf-page" data-tdoc-pdf-page="${e}" style="aspect-ratio:${Math.round(s*100)/100}/${Math.round(a*100)/100}">
<img src="${E(i)}" alt="Page ${e}" width="${Math.round(s)}" height="${Math.round(a)}">
<div class="tdoc-pdf-text">
${h.join(`
`)}
</div>
</section>`}const T=`
html,body{margin:0;background:#f0f0ee}
.tdoc-pdf{max-width:900px;margin:0 auto;padding:24px 16px 48px}
.tdoc-pdf-page{position:relative;container-type:inline-size;margin:0 0 28px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.18)}
.tdoc-pdf-page::after{content:attr(data-tdoc-pdf-page);position:absolute;right:0;bottom:-21px;font:12px/1 system-ui,sans-serif;color:#6b6a66;user-select:none}
.tdoc-pdf .tdoc-pdf-page>img{position:absolute;inset:0;display:block;width:100%;height:100%;max-width:none;margin:0!important;padding:0;border:0;border-radius:0;box-shadow:none}
.tdoc-pdf-text{position:absolute;inset:0;overflow:hidden;line-height:1}
.tdoc-pdf-text>span{position:absolute;color:transparent;white-space:pre;font-family:Helvetica,Arial,sans-serif;text-align:justify;text-align-last:justify;cursor:text}
.tdoc-pdf-text>span::selection{background:rgba(22,82,240,.28);color:transparent}
`.trim();function Z(e,n){return`<!doctype html>
<html lang="en" data-tdoc-design="custom">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${E(e)}</title>
<style>
${T}
</style>
</head>
<body>
<main class="tdoc-pdf" data-tdoc-pdf="${n.length}">
${n.join(`
`)}
</main>
</body>
</html>
`}function J(e,n=1){if(!W(e))return["no text layer (a scanned PDF?): the pages publish as images, and comments can only be on a whole page image, not on its words. Run OCR first (e.g. `ocrmypdf in.pdf out.pdf`) to comment on the text."];const s=e.map((a,h)=>a.lines.length?0:n+h).filter(Boolean);return s.length?[`no text on page${s.length===1?"":"s"} ${s.join(", ")}: comments there can only be on the page image.`]:[]}function W(e){return e.reduce((n,i)=>n+i.lines.reduce((s,a)=>s+a.text.split(" ").length,0),0)}function K(e,n={},i=[1,0,0,-1,0,0]){const[s,a,h,c,m,g]=i,y=[];let t=null,b=!1;const w=()=>{if(t){const o=t.text.replace(/\s+/g," ").trim();o&&y.push({x0:t.x0,y0:t.y0,x1:t.x1,y1:t.y1,text:o})}t=null};for(const o of e||[]){if(!o||typeof o.str!="string")continue;const r=Array.isArray(o.transform)?o.transform:[1,0,0,1,0,0],k=s*r[0]+h*r[1],v=a*r[0]+c*r[1],P=s*r[2]+h*r[3],j=a*r[2]+c*r[3],f=s*r[4]+h*r[5]+m,u=a*r[4]+c*r[5]+g,p=Math.hypot(P,j)||Math.hypot(k,v)||d(o.height,0),_=Math.hypot(s,a)||1,R=Math.abs(d(o.width))*_,l=n[o.fontName]||{},B=Number.isFinite(l.ascent)&&l.ascent>0?l.ascent:Number.isFinite(l.descent)&&l.descent<0?1+l.descent:.8,D=Number.isFinite(l.descent)&&l.descent<0?-l.descent:.2,x=o.str,F=!x.trim();if(!(p>0)||!Number.isFinite(f)||!Number.isFinite(u)){o.hasEOL&&(b=!0);continue}const S=u-B*p,N=u+D*p,q=f+R;if(t&&!b){const H=Math.abs(u-t.baseline)<=Math.max(t.size,p)*.35,z=f-t.x1,I=z>Math.max(t.size,p)*2.2||z<-Math.max(t.size,p)*.6;(!H||I&&!F)&&w()}else b&&w();if(b=!!o.hasEOL,F){t&&x.length&&(t.text+=" ");continue}if(!t){t={x0:f,y0:S,x1:q,y1:N,baseline:u,size:p,text:x};continue}f-t.x1>Math.min(t.size,p)*.15&&!/\s$/.test(t.text)&&!/^\s/.test(x)&&(t.text+=" "),t.text+=x,t.x0=Math.min(t.x0,f),t.x1=Math.max(t.x1,q),t.y0=Math.min(t.y0,S),t.y1=Math.max(t.y1,N)}return w(),y.map(o=>({x0:$(o.x0),y0:$(o.y0),x1:$(o.x1),y1:$(o.y1),text:o.text}))}const $=e=>Math.round(e*100)/100;export{C as DEFAULT_MAX_BYTES,X as MAX_PAGES,T as PDF_CSS,U as PdfImportError,G as RENDER_STEPS,W as countWords,Z as documentHtml,E as escapeHtml,K as linesFromTextItems,Y as pageSection,L as textEms,J as textLayerWarnings};
