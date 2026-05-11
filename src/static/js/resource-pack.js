/*!
 * resource-pack.js
 *
 * 暴露：window.CXResourcePack
 *   .showCachedDialog()   打开资源管理弹层（委托给 SongResources）
 *   .showPacksDialog()    同上（兼容旧调用）
 */
(function (win) {
  'use strict';

  function _openDialog() {
    if (win.SongResources && win.SongResources.showDialog) {
      win.SongResources.showDialog();
    }
  }

  win.CXResourcePack = {
    showCachedDialog: _openDialog,
    showPacksDialog:  _openDialog,
  };

}(window));
