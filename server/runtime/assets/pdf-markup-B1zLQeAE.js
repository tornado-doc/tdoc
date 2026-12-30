const Y=50,U=1945600,Z=[{dpi:110,quality:72},{dpi:96,quality:62},{dpi:84,quality:55},{dpi:72,quality:48},{dpi:60,quality:42}],J=300,K=[{dpi:150,quality:75},{dpi:120,quality:70},{dpi:96,quality:62},{dpi:72,quality:55}],X=4*1024*1024,H=100*1024*1024;function Q(e){return Math.min(X,Math.floor(H/Math.max(1,Number(e)||1)))}const V=`/d/${"s".repeat(64)}/assets/${"0".repeat(64)}.jpg`;class tt extends Error{constructor(n,i){super(n),this.name="PdfImportError",this.code=i||"import_failed"}}function P(e){return String(e).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}function R(e){return P(e).replace(/data-tdoc-provider|tdoc-frame-probe/gi,n=>n.replace(/-/g,"&#45;"))}function I(e){let n=0;for(const i of e)i===" "?n+=.28:/[ilIjtf.,;:'!|()[\]]/.test(i)?n+=.3:/[mwMW]/.test(i)?n+=.86:/[A-Z0-9%&@#]/.test(i)?n+=.66:n+=.54;return n}const M=e=>`${(Math.round(e*1e3)/1e3).toString()}%`,q=e=>`${(Math.round(e*1e3)/1e3).toString()}cqw`,p=(e,n=0)=>Number.isFinite(e)?e:n;function et(e,n,i,{lazy:a=!1}={}){const s=p(n.width)>0?n.width:612,r=p(n.height)>0?n.height:792,u=n.lines.map(d=>{const m=Math.max(1,p(d.y1)-p(d.y0)),x=Math.max(1,p(d.x1)-p(d.x0)),t=Math.min(m,x/Math.max(.5,I(d.text)));return`<span style="${`left:${M(p(d.x0)/s*100)};top:${M(p(d.y0)/r*100)};width:${M(x/s*100)};height:${M(m/r*100)};line-height:${q(m/s*100)};font-size:${q(t/s*100)}`}">${R(d.text)}</span><br>`});return`<section id="pdf-page-${e}" class="tdoc-pdf-page" data-tdoc-pdf-page="${e}" style="aspect-ratio:${Math.round(s*100)/100}/${Math.round(r*100)/100}">
<img src="${P(i)}" alt="Page ${e}"${a?' loading="lazy" decoding="async"':""} width="${Math.round(s)}" height="${Math.round(r)}">
<div class="tdoc-pdf-text">
${u.join(`
`)}
</div>
</section>`}const W=`
html,body{margin:0;background:#f0f0ee}
.tdoc-pdf{max-width:900px;margin:0 auto;padding:24px 16px 48px}
.tdoc-pdf-page{position:relative;container-type:inline-size;margin:0 0 28px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.18)}
.tdoc-pdf-page::after{content:attr(data-tdoc-pdf-page);position:absolute;right:0;bottom:-21px;font:12px/1 system-ui,sans-serif;color:#6b6a66;user-select:none}
.tdoc-pdf .tdoc-pdf-page>img{position:absolute;inset:0;display:block;width:100%;height:100%;max-width:none;margin:0!important;padding:0;border:0;border-radius:0;box-shadow:none}
.tdoc-pdf-text{position:absolute;inset:0;overflow:hidden;line-height:1}
.tdoc-pdf-text>span{position:absolute;color:transparent;white-space:pre;font-family:Helvetica,Arial,sans-serif;text-align:justify;text-align-last:justify;cursor:text}
.tdoc-pdf-text>span::selection{background:rgba(22,82,240,.28);color:transparent}
`.trim();function nt(e,n){return`<!doctype html>
<html lang="en" data-tdoc-design="custom">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${R(e)}</title>
<style>
${W}
</style>
</head>
<body>
<main class="tdoc-pdf" data-tdoc-pdf="${n.length}">
${n.join(`
`)}
</main>
</body>
</html>
`}function ot(e,n=1){if(!C(e))return["no text layer (a scanned PDF?): the pages publish as images, and comments can only be on a whole page image, not on its words. Run OCR first (e.g. `ocrmypdf in.pdf out.pdf`) to comment on the text."];const a=e.map((s,r)=>s.lines.length?0:n+r).filter(Boolean);return a.length?[`no text on page${a.length===1?"":"s"} ${a.join(", ")}: comments there can only be on the page image.`]:[]}function C(e){return e.reduce((n,i)=>n+i.lines.reduce((a,s)=>a+s.text.split(" ").length,0),0)}function st(e,n={},i=[1,0,0,-1,0,0]){const[a,s,r,u,d,m]=i,x=[];let t=null,g=!1;const w=()=>{if(t){const o=t.text.replace(/\s+/g," ").trim();o&&x.push({x0:t.x0,y0:t.y0,x1:t.x1,y1:t.y1,text:o})}t=null};for(const o of e||[]){if(!o||typeof o.str!="string")continue;const c=Array.isArray(o.transform)?o.transform:[1,0,0,1,0,0],F=a*c[0]+r*c[1],N=s*c[0]+u*c[1],z=a*c[2]+r*c[3],v=s*c[2]+u*c[3],f=a*c[4]+r*c[5]+d,y=s*c[4]+u*c[5]+m,h=Math.hypot(z,v)||Math.hypot(F,N)||p(o.height,0),O=Math.hypot(a,s)||1,j=Math.abs(p(o.width))*O,l=n[o.fontName]||{},k=Number.isFinite(l.ascent)&&l.ascent>0?l.ascent:Number.isFinite(l.descent)&&l.descent<0?1+l.descent:.8,D=Number.isFinite(l.descent)&&l.descent<0?-l.descent:.2,b=o.str,E=!b.trim();if(!(h>0)||!Number.isFinite(f)||!Number.isFinite(y)){o.hasEOL&&(g=!0);continue}const S=y-k*h,_=y+D*h,A=f+j;if(t&&!g){const B=Math.abs(y-t.baseline)<=Math.max(t.size,h)*.35,T=f-t.x1,L=T>Math.max(t.size,h)*2.2||T<-Math.max(t.size,h)*.6;(!B||L&&!E)&&w()}else g&&w();if(g=!!o.hasEOL,E){t&&b.length&&(t.text+=" ");continue}if(!t){t={x0:f,y0:S,x1:A,y1:_,baseline:y,size:h,text:b};continue}f-t.x1>Math.min(t.size,h)*.15&&!/\s$/.test(t.text)&&!/^\s/.test(b)&&(t.text+=" "),t.text+=b,t.x0=Math.min(t.x0,f),t.x1=Math.max(t.x1,A),t.y0=Math.min(t.y0,S),t.y1=Math.max(t.y1,_)}return w(),x.map(o=>({x0:$(o.x0),y0:$(o.y0),x1:$(o.x1),y1:$(o.y1),text:o.text}))}const $=e=>Math.round(e*100)/100;export{U as DEFAULT_MAX_BYTES,Y as MAX_PAGES,J as MAX_PAGES_STORED,W as PDF_CSS,tt as PdfImportError,Z as RENDER_STEPS,V as STORED_PATH_SAMPLE,X as STORE_FILE_MAX,H as STORE_MAX_BYTES,K as STORE_RENDER_STEPS,C as countWords,nt as documentHtml,P as escapeHtml,R as escapeText,st as linesFromTextItems,et as pageSection,Q as storePageBudget,I as textEms,ot as textLayerWarnings};
