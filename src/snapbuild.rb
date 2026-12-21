# encoding: UTF-8
# 秒筑 (SnapBuild) - SketchUp CAD 参数化户型建模插件入口

require 'sketchup'
require 'extensions'

module SnapBuild
  PLUGIN_ID   = 'snapbuild'.freeze
  PLUGIN_NAME = '秒筑 SnapBuild'.freeze
  VERSION     = '0.4.3'.freeze
  ROOT_DIR    = File.expand_path('snapbuild', __dir__)

  unless file_loaded?(__FILE__)
    ext = SketchupExtension.new(PLUGIN_NAME, File.join(ROOT_DIR, 'main'))
    ext.description = '上传 CAD 图纸 (.dxf/.dwg)，纯本地 0 Token 生成可调参数三维户型与吊顶造型模型，支持单体门窗、CAD 吊顶分区与选中回溯编辑。'
    ext.version     = VERSION
    ext.copyright   = 'SnapBuild © 2026'
    ext.creator     = '秒筑 SnapBuild'
    Sketchup.register_extension(ext, true)
    file_loaded(__FILE__)
  end
end
