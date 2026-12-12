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
        @editing_instance = inst
        @editing_definition = inst.definition
        names = inst.definition.entities.grep(Sketchup::Group).map(&:name)
        call_js('onSelectionHouseLoaded', json_str, inst.definition.name, names.include?('吊顶造型'), inst.definition.instances.length, inst.persistent_id.to_s,
                BayWindow.glazed_ids(inst.definition, JSON.parse(json_str)))
      else
        @editing_instance = nil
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

      @dialog.add_action_callback('pick_ceiling_cad_file') do |_ctx|
        path = UI.openpanel('选择 CAD 天花布置图 (.dxf / .dwg)', '', 'CAD 天花图纸|*.dxf;*.dwg||')
        if path.nil? || path.empty?
          push_status('已取消选择天花图纸', '')
          next
        end
        handle_ceiling_cad_file(path)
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

      @dialog.add_action_callback('load_house_to_su') do |_ctx, json_str, opts|
        handle_load_house(json_str, opts || {})
      end

      @dialog.add_action_callback('apply_house_update') do |_ctx, json_str, opts|
        handle_apply_update(json_str, opts || {})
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

    def handle_ceiling_cad_file(path)
      ext = File.extname(path).downcase
      file_name = File.basename(path)

      if ext == '.dxf'
        b64 = CadBridge.read_dxf_base64(path)
        call_js('onCeilingDxfLoaded', b64, file_name)
      elsif ext == '.dwg'
        push_status('正在调用 SketchUp 原生引擎提取天花 DWG 线条...', '')
        model = Sketchup.active_model
        raw = CadBridge.extract_dwg_via_su(model, path)
        call_js('onCeilingRawCadLoaded', JSON.generate(raw), file_name)
      else
        push_status("暂不支持该文件格式：#{ext}", 'error')
      end
    rescue StandardError => e
      push_status("读取天花图纸失败：#{e.message}", 'error')
    end

    def handle_load_house(json_str, options = nil)
      raise '面板版本已更新，请关闭并重新打开秒筑面板' unless options
      schema = JSON.parse(json_str)
      model = Sketchup.active_model
      wireframe = Builder.build_wireframe_points(schema)
      raise '未识别到墙线' if wireframe.empty?
      tool = PlaceHouseTool.new(model, schema, wireframe, options) do |placed, error|
        if error
          push_status("未生成户型，#{error}", 'error')
        elsif placed
          push_status('放置完成，隐藏天花、吊顶造型及灯具标记可俯视室内', 'ok')
        else
          push_status('已取消放置', '')
        end
      end
      model.select_tool(tool)
      push_status('单击放置户型，Esc 取消', 'ok')
    rescue StandardError => e
      push_status("无法放置户型，#{e.message}", 'error')
    end

    def handle_apply_update(json_str, options = nil)
      raise '面板版本已更新，请关闭并重新打开秒筑面板' unless options
      model = Sketchup.active_model
      inst = @editing_instance
      unless inst && inst.valid? && model.selection.length == 1 && model.selection.first == inst &&
             inst.definition == @editing_definition && options['target'] == inst.persistent_id.to_s
        raise '选中对象已变化，请重新选择户型'
      end
      raise '请先解锁户型' if inst.locked?
      schema = JSON.parse(json_str)
      Builder.transaction(model, '秒筑更新户型参数') do
        if inst.definition.instances.length > 1 && options['shared'] != true
          inst.make_unique
        end
        Builder.update_house_definition!(model, inst.definition, schema, options)
      end
      @editing_definition = inst.definition
      model.active_view.invalidate
      sync_current_selection
      push_status('已原地更新户型', 'ok')
    rescue StandardError => e
      push_status("更新失败，#{e.message}", 'error')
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
