'use strict';
const fs=require('node:fs'),path=require('node:path');
const bundles=new Map();
function load(root){
 root=path.resolve(root);if(bundles.has(root))return bundles.get(root);
 const source=name=>fs.readFileSync(path.join(root,'src',name),'utf8');
 const join=names=>names.map(name=>source(name)+'\n;').join('\n');
 const before=join(['automation-config.js','login-profiles.js']);
 const ui=path.join(root,'src/ocs-ui/renderer.js'),hasRenderer=fs.existsSync(ui);
 const files=['version-ui.js','dialogs.js','restart-prompts.js','answer-settings.js','account-tags.js','ai-config.js','ai-providers.js','soutijiang-ui.js','provider-config-ui.js','client-environment.js','enrollment-year.js','import-conflicts.js','account-form.js'];
 if(hasRenderer)files.push('question-bank-config.js','ocs-ui/renderer.js','credential-sync.js','account-order.js','monitor-layout.js','star-course-batch-ui.js','launch-plans-ui.js','application-ui.js','ocs-plugins-ui.js','getting-started.js','first-use-setup.js');
 let after=join(files);
 if(hasRenderer){for(const file of ['scroll-follow.js','task-state.js'])after+='\n'+fs.readFileSync(path.join(root,'star-runtime/web/dist',file),'utf8')+'\n;';after+='\n'+join(['star-monitor-ui.js','workspace-ui.js'])+'\nwindow.XingchanOCSPoC.install({enableBrowserLaunchHook:true});';}
 const styles=['dialogs.css'];if(fs.existsSync(path.join(root,'src/ocs-ui/renderer.css')))styles.push('ocs-ui/renderer.css');
 styles.push('workspace-ui.css','application-ui.css','getting-started.css','native-notifications.css','account-checks-ui.css');
 const value={before,after,css:styles.map(source).join('\n')};bundles.set(root,value);return value;
}
module.exports={load};
