import sys,json,re,os,shutil
repo,out=sys.argv[1:]
src=open(repo+'/src-tauri/src/commands/project_creation.rs').read()
body=src[src.index('fn add_tauri_files'):]; body=re.split(r'\n(?:pub )?fn |\n#\[cfg', body[10:])[0]
name='Wizard Tauri'; slug='wizard-tauri'
unesc=lambda s: json.loads('"'+s.replace("\\'","'")+'"')
for m in re.finditer(r'add\(\s*files,\s*"([^"]+)",\s*(format!\()?"((?:[^"\\]|\\.)*)"',body):
    p,f,t=m.groups(); t=unesc(t)
    if f: t=t.replace('{{','\0').replace('}}','\1').replace('{name}',name).replace('{slug}',slug).replace('\0','{').replace('\1','}')
    q=os.path.join(out,p); os.makedirs(os.path.dirname(q),exist_ok=True); open(q,'w').write(t); print(p,len(t))
pk=re.search(r'let package = serde_json::json!\((\{.*?\})\);\n',body,re.S).group(1).replace('"name": slug','"name": "%s"'%slug)
open(out+'/package.json','w').write(json.dumps(json.loads(pk),indent=2)+'\n')
tj=re.search(r'let tauri = serde_json::json!\((\{.*?\})\);\n',body,re.S).group(1).replace('"productName": name','"productName": "x"').replace('"title": name','"title": "x"'); tj=re.sub(r'format!\([^)]*\)\)','"com.craidd.wizardtauri"',tj)
open(out+'/src-tauri/tauri.conf.json','w').write(json.dumps(json.loads(tj),indent=2))
os.makedirs(out+'/src-tauri/icons',exist_ok=True); shutil.copy(repo+'/src-tauri/templates/tauri-react/icon.png',out+'/src-tauri/icons/icon.png')
