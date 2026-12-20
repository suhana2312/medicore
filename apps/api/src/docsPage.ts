/**
 * Self-contained interactive OpenAPI Explorer HTML page served at /api/v1/docs
 * (Zero external CDN dependency so it works offline & behind strict CSP.)
 */
export function renderDocsHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>MediCore API Documentation (OpenAPI 3.1)</title>
  <style>
    body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;background:#f8fafc;color:#0f172a;line-height:1.5}
    header{background:#134e4a;color:#fff;padding:1.25rem 2rem;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:1rem}
    header h1{margin:0;font-size:1.25rem}
    header a{color:#99f6e4;font-size:.875rem}
    main{max-width:1100px;margin:1.5rem auto;padding:0 1.25rem}
    .meta{background:#fff;border:1px solid #e2e8f0;border-radius:.75rem;padding:1rem 1.25rem;margin-bottom:1.25rem}
    .card{background:#fff;border:1px solid #e2e8f0;border-radius:.75rem;margin-bottom:.75rem;overflow:hidden}
    .card-hdr{display:flex;align-items:center;gap:.75rem;padding:.75rem 1rem;border-bottom:1px solid #f1f5f9;font-size:.9rem}
    .method{font-size:.7rem;font-weight:700;padding:.2rem .55rem;border-radius:.35rem;text-transform:uppercase;color:#fff}
    .GET{background:#0284c7}.POST{background:#0d9488}.PUT,.PATCH{background:#d97706}.DELETE{background:#dc2626}
    .path{font-family:ui-monospace,Consolas,monospace;font-weight:600}
    .summary{color:#475569;margin-left:auto;font-size:.8rem}
    .card-body{padding:.75rem 1rem;font-size:.82rem;color:#334155;background:#fcfdff}
    pre{background:#0f172a;color:#e2e8f0;padding:.75rem;border-radius:.5rem;overflow:auto;font-size:.75rem}
    input{padding:.5rem .75rem;border:1px solid #cbd5e1;border-radius:.5rem;width:100%;max-width:340px;font-size:.875rem}
  </style>
</head>
<body>
  <header>
    <div>
      <h1>MediCore Hospital API Explorer</h1>
      <div style="font-size:.8rem;color:#ccfbf1">OpenAPI 3.1 • REST + SSE + FHIR R4 Mock + MCP Tools</div>
    </div>
    <a href="/api/v1/openapi.json" target="_blank">Download OpenAPI JSON ↗</a>
  </header>
  <main>
    <div class="meta">
      <div id="info">Loading specification...</div>
      <div style="margin-top:.75rem"><input id="filter" placeholder="Filter endpoints (e.g. appointments, ai, fhir)..." /></div>
    </div>
    <div id="endpoints"></div>
    <section class="meta" style="margin-top:1.5rem">
      <h2 style="margin-top:0;font-size:1rem">MCP Allowlisted Tool Schemas</h2>
      <pre id="mcp">Loading...</pre>
    </section>
  </main>
  <script>
    fetch('/api/v1/openapi.json').then(r=>r.json()).then(spec=>{
      document.getElementById('info').innerHTML = '<strong>'+spec.info.title+'</strong> v'+spec.info.version+'<br><span style="color:#475569;font-size:.85rem">'+spec.info.description+'</span>';
      document.getElementById('mcp').textContent = JSON.stringify(spec['x-medicore-mcp-tools'] || [], null, 2);
      const container = document.getElementById('endpoints');
      const items = [];
      for (const [p, methods] of Object.entries(spec.paths)) {
        for (const [m, op] of Object.entries(methods)) {
          items.push({path:p, method:m.toUpperCase(), op});
        }
      }
      function render(q){
        container.innerHTML = '';
        items.filter(i => !q || (i.path+' '+i.method+' '+(i.op.summary||'')).toLowerCase().includes(q.toLowerCase()))
          .forEach(i=>{
            const div = document.createElement('div');
            div.className='card';
            const resCodes = Object.entries(i.op.responses||{}).map(([c,v])=>'<code>'+c+'</code> '+(v.description||'')).join(' · ');
            const sec = Array.isArray(i.op.security) && i.op.security.length===0 ? 'Public' : 'Bearer JWT';
            div.innerHTML = '<div class="card-hdr"><span class="method '+i.method+'">'+i.method+'</span><span class="path">'+i.path+'</span><span class="summary">'+(i.op.summary||'')+'</span></div><div class="card-body"><strong>Auth:</strong> '+sec+' &nbsp;|&nbsp; <strong>Responses:</strong> '+resCodes+'</div>';
            container.appendChild(div);
          });
      }
      render('');
      document.getElementById('filter').addEventListener('input', e=>render(e.target.value));
    });
  </script>
</body>
</html>`;
}
