# encoding: UTF-8
# 秒筑 (SnapBuild) - 主入口、工具栏、菜单、热重载与选择监听器

require 'sketchup'
require_relative 'cad_bridge'
require_relative 'builder'
require_relative 'place_tool'
require_relative 'dialog'

module SnapBuild
  class SelectionSyncObserver < Sketchup::SelectionObserver
    def onSelectionBulkChange(selection)
      SnapBuild.dialog.notify_selection_changed(selection)
    end

    def onSelectionCleared(selection)
      SnapBuild.dialog.notify_selection_changed(selection)
    end
  end

  class ModelAttachObserver < Sketchup::AppObserver
    def onNewModel(model)
      SnapBuild.attach_selection_observer(model)
    end

    def onOpenModel(model)
      SnapBuild.attach_selection_observer(model)
    end
  end

  class << self
    def dialog
      @dialog ||= DialogController.new
    end

    def open_dialog
      dialog.show
    end

    def attach_selection_observer(model)
      return unless model && model.valid?

      @sel_observer ||= SelectionSyncObserver.new
      model.selection.remove_observer(@sel_observer)
      model.selection.add_observer(@sel_observer)
    end

    # 开发调试热重载：修改源码后无需重启 SketchUp 2027
    def reload!
      %w[cad_bridge.rb wall_solids.rb bay_window.rb builder.rb place_tool.rb dialog.rb main.rb].each do |file|
        load File.join(ROOT_DIR, file)
      end
      puts "[SnapBuild] 热重载完成 v#{VERSION}"
      UI.messagebox("秒筑 SnapBuild v#{VERSION} 已重新加载！")
    end

    def setup_ui
      return if @ui_initialized

      @ui_initialized = true
      icon_path = File.join(ROOT_DIR, 'assets', 'snapbuild_icon.svg')

      cmd = UI::Command.new('秒筑 · 参数建模') { open_dialog }
      cmd.tooltip = '秒筑 SnapBuild：上传 CAD 生成可调参数三维户型'
      cmd.status_bar_text = '打开秒筑参数建模面板（纯本地 0 Token）'
      if File.exist?(icon_path)
        cmd.small_icon = icon_path
        cmd.large_icon = icon_path
      end

      toolbar = UI::Toolbar.new('秒筑 SnapBuild')
      toolbar.add_item(cmd)
      toolbar.restore

      ext_menu = UI.menu('Plugins')
      sub_menu = ext_menu.add_submenu('秒筑 SnapBuild')
      sub_menu.add_item(cmd)
      sub_menu.add_separator
      sub_menu.add_item('重载秒筑（开发调试）') { reload! }

      @app_observer ||= ModelAttachObserver.new
      Sketchup.remove_observer(@app_observer)
      Sketchup.add_observer(@app_observer)
      attach_selection_observer(Sketchup.active_model)
    end
  end

  setup_ui
end
