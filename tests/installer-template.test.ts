// @vitest-environment node
import { expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
it('安装模板暂存主程序并关闭框架缓存，构建进程只读取独立模板', () => {
  const script = `import fs from 'node:fs/promises';
    import path from 'node:path';
    import { createRequire } from 'node:module';
    import { withoutInstallerCache, prepareNsisTemplate } from './scripts/prepare-nsis.mjs';
    const source=await fs.readFile('node_modules/app-builder-lib/templates/nsis/include/installer.nsh','utf8');
    const updated=withoutInstallerCache(source);
    if(!updated.includes('File "/oname=')||!updated.includes('!macro registryAddInstallInfo'))process.exit(2);
    if(!updated.includes('DC_InstallStage 2'))process.exit(7);
    let refused=0;for(const bad of ['',source+source]){try{withoutInstallerCache(bad);}catch{refused++;}}
    if(refused!==2)process.exit(3);
    const base=path.resolve('.test-data');await fs.mkdir(base,{recursive:true});
    const root=await fs.mkdtemp(path.join(base,'nsis-template-'));
    const dependencies=path.resolve('node_modules/app-builder-lib/templates/nsis');
    const names=['include/extractAppPackage.nsh','installSection.nsh','include/installUtil.nsh','installer.nsi','assistedInstaller.nsh','uninstaller.nsh'];
    const originals=await Promise.all(names.map(name=>fs.readFile(path.join(dependencies,name),'utf8')));
    try {
        await prepareNsisTemplate(root);
        const file=path.join(root,'include/installer.nsh');
        if(await fs.readFile(file,'utf8')!==updated)throw new Error('未替换缓存指令');
        const [extract,section,uninstall,uninstallConfirm,uninstallProgress,uninstallSection]=
          await Promise.all(names.map(name=>fs.readFile(path.join(root,name),'utf8')));
        if(!uninstallConfirm.includes('PageCallbacks un.DC_ShowUninstallConfirm un.DC_LeaveUninstallConfirm')||
          !uninstallProgress.includes('MUI_PAGE_CUSTOMFUNCTION_SHOW un.DC_ShowUninstallProgress'))
          throw new Error('卸载向导未挂接自定义页面');
        const removalCheck=uninstallSection.indexOf('Call un.DC_CheckProgramRemoval');
        if(removalCheck<=uninstallSection.indexOf('RMDir /r $INSTDIR')||
          removalCheck>=uninstallSection.indexOf('DeleteRegKey SHELL_CONTEXT'))
          throw new Error('卸载结果必须在删除安装注册项前核验');
        if(!extract.includes('SetOutPath "$PLUGINSDIR')||extract.includes('CopyFiles')||(extract.match(/^ *Nsis7z::Extract/gm)||[]).length!==1)
          throw new Error('解压流程可提前写入主程序');
        if(!updated.includes('Call DC_VerifyPreparedProgram')||!updated.includes('Call DC_CopyPreparedProgram')||
          section.indexOf('!insertmacro DC_PrepareEmbeddedProgram')<0||
          section.indexOf('!insertmacro DC_PrepareEmbeddedProgram')>=section.indexOf('Call DC_WithdrawProgram')||
          section.indexOf('Call DC_WithdrawProgram')>=section.indexOf('!insertmacro uninstallOldVersion SHELL_CONTEXT')||
          section.indexOf('Call DC_PrepareProgramDestination')<0||
          section.indexOf('Call DC_PrepareProgramDestination')>=section.indexOf('!insertmacro installApplicationFiles')||
          section.indexOf('Call DC_PublishProgram')<=section.indexOf('!insertmacro installApplicationFiles'))
          throw new Error('主程序的关闭或恢复位置有误');
        if(section.includes('!insertmacro addStartMenuLink') || section.includes('!insertmacro addDesktopLink'))
          throw new Error('框架仍在重复写入快捷方式');
        if(!uninstall.includes('$DC_BackupSource == $installationDir') || !uninstall.includes('$isTryToKeepShortcuts "true"') ||
          !uninstall.includes('$0 --keep-shortcuts'))
          throw new Error('原地升级会卸载快捷方式');
        const require=createRequire(import.meta.url);
        process.env.YOTOO_INSTALLER_TEMPLATES=root;
        require('./scripts/electron-installer-payload.cjs');
        const selected=require('app-builder-lib/out/targets/nsis/nsisUtil').nsisTemplatesDir;
        if(selected!==root)throw new Error('构建进程未使用独立模板');
        if(await fs.readFile(path.join(dependencies,'include/installer.nsh'),'utf8')!==source)process.exit(4);
        for(const [index,name] of names.entries())
          if(await fs.readFile(path.join(dependencies,name),'utf8')!==originals[index])process.exit(5);
    }finally{if(path.dirname(root)!==base)throw new Error('越界');await fs.rm(root,{recursive:true,force:true});}
    console.log('ok');`;
  expect(
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 12_000,
    }).trim(),
  ).toBe('ok');
}, 15_000);
