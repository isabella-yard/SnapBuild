# encoding: UTF-8
# 秒筑 (SnapBuild) - HtmlDialog 窗口与双向通信控制器

require 'json'

module SnapBuild
  class DialogController
    attr_reader :editing_definition

    def initialize
      @dialog = nil
      @editing_definition = nil
    end

    def visible?
      @dialog && @dialog.visible?
    end

    def show
      if @dialog && @dialog.visible?
        @dialog.bring_to_front
        sync_current_selection
        return
      end

      @dialog = UI::HtmlDialog.new(
        dialog_title: "#{PLUGIN_NAME} · 参数建模",
        preferences_key: 'com.snapbuild.parametric.dialog',
        scrollable: false,
        resizable: true,
        width: 980,
        height: 680,
        min_width: 720,
        min_height: 520,
        style: UI::HtmlDialog::STYLE_DIALOG
      )

      html_path = File.join(ROOT_DIR, 'ui', 'index.html')
      @dialog.set_file(html_path)
      bind_callbacks
      @dialog.center
      @dialog.show
    end

    def notify_selection_changed(selection)
      return unless visible?

      if selection && selection.length == 1 && Builder.snapbuild_instance?(selection.first)
        inst = selection.first
        json_str = Builder.read_schema_json(inst)
        @editing_definition = inst.definition
        call_js('onSelectionHouseLoaded', json_str, inst.definition.name)
      else
        @editing_definition = nil
        call_js('onSelectionCleared')
      end
    end

    def sync_current_selection
      model = Sketchup.active_model
      return unless model

      notify_selection_changed(model.selection)
    end

    private

    def bind_callbacks
      @dialog.add_action_callback('ui_ready') do |_ctx|
        sync_current_selection
      end

      @dialog.add_action_callback('pick_cad_file') do |_ctx|
        path = UI.openpanel('选择 CAD 户型图纸 (.dxf / .dwg)', '', 'CAD 图纸|*.dxf;*.dwg||')
        if path.nil? || path.empty?
          push_status('已取消选择图纸', '')
          next
        end
        handle_cad_file(path)
      end

      @dialog.add_action_callback('load_sample_dxf') do |_ctx|
        candidates = [
          File.join(ROOT_DIR, 'assets', 'test_house.dxf'),
          File.expand_path(File.join(ROOT_DIR, '..', '..', 'samples', 'test_house.dxf'))
        ]
        sample_path = candidates.find { |p| File.exist?(p) }
        if sample_path
          handle_cad_file(sample_path)
        else
          push_status('未找到内置示例户型文件 test_house.dxf', 'error')
        end
      end

      @dialog.add_action_callback('load_house_to_su') do |_ctx, json_str|
        handle_load_house(json_str)
      end

      @dialog.add_action_callback('apply_house_update') do |_ctx, json_str|
        handle_apply_update(json_str)
      end
    end

    def handle_cad_file(path)
      ext = File.extname(path).downcase
      file_name = File.basename(path)

      if ext == '.dxf'
        b64 = CadBridge.read_dxf_base64(path)
        call_js('onDxfTextLoaded', b64, file_name)
      elsif ext == '.dwg'
        push_status('正在调用 SketchUp 原生引擎提取 DWG 线条...', '')
        model = Sketchup.active_model
        raw = CadBridge.extract_dwg_via_su(model, path)
        call_js('onRawCadLoaded', JSON.generate(raw), file_name)
      else
        push_status("暂不支持该文件格式：#{ext}", 'error')
      end
    rescue StandardError => e
      push_status("读取图纸失败：#{e.message}", 'error')
    end

    def handle_load_house(json_str)
      model = Sketchup.active_model
      return unless model

      schema = JSON.parse(json_str)
      defn = nil
      model.start_operation('秒筑生成户型定义', true)
      begin
        defn = Builder.create_house_definition(model, schema)
      ensure
        model.commit_operation
      end

      wireframe_pts = Builder.build_wireframe_points(schema)
      push_status('构件已生成，在模型里点一下放置（Esc 取消）', 'ok')

      tool = PlaceHouseTool.new(defn, wireframe_pts) do |placed|
        if placed
          push_status('户型放置完成！隐藏「天花」标记即可俯视室内', 'ok')
        else
          push_status('已取消放置，可继续调整参数后重新载入', '')
        end
      end
      model.select_tool(tool)
    rescue StandardError => e
      push_status("生成模型失败：#{e.message}", 'error')
    end

    def handle_apply_update(json_str)
      model = Sketchup.active_model
      return unless model

      defn = @editing_definition
      if defn.nil? || !defn.valid?
        sel = model.selection
        defn = sel.first.definition if sel.length == 1 && Builder.snapbuild_instance?(sel.first)
      end

      if defn.nil? || !defn.valid?
        push_status('未找到可更新的秒筑组件，请重新选中或点击载入', 'error')
        return
      end

      schema = JSON.parse(json_str)
      model.start_operation('秒筑更新户型参数', true)
      begin
        Builder.update_house_definition!(model, defn, schema)
      ensure
        model.commit_operation
      end
      model.active_view.invalidate
      push_status('参数已应用，户型模型已原地更新', 'ok')
    rescue StandardError => e
      push_status("原地更新失败：#{e.message}", 'error')
    end

    def push_status(msg, kind)
      call_js('onStatus', msg, kind)
    end

    def call_js(method_name, *args)
      return unless @dialog && @dialog.visible?

      encoded_args = args.map { |a| JSON.generate(a) }.join(', ')
      @dialog.execute_script("window.SnapBuildApp && window.SnapBuildApp.#{method_name}(#{encoded_args});")
    end
  end
end
