# encoding: UTF-8
# 秒筑 (SnapBuild) - CAD (.dxf / .dwg) 原生读取与借道提取桥

require 'base64'
require 'json'

module SnapBuild
  module CadBridge
    module_function

    # 读取 DXF 文件内容并转为 UTF-8 Base64（自动兼容 GBK/GB18030 中文图层名）
    def read_dxf_base64(file_path)
      raw = File.binread(file_path)
      text = decode_to_utf8(raw)
      Base64.strict_encode64(text)
    end

    def decode_to_utf8(raw_bytes)
      str = raw_bytes.dup.force_encoding('UTF-8')
      return str if str.valid_encoding?

      %w[GB18030 GBK Windows-1252].each do |enc|
        begin
          converted = raw_bytes.dup.force_encoding(enc).encode('UTF-8')
          return converted if converted.valid_encoding?
        rescue StandardError
          next
        end
      end
      raw_bytes.encode('UTF-8', invalid: :replace, undef: :replace, replace: '')
    end

    # 借道 SketchUp 2027 原生 DWG 导入器：在临时事务提取 2D 线段与圆弧后无痕回滚，零第三方依赖
    def extract_dwg_via_su(model, file_path)
      before_entities = model.active_entities.to_a
      segments = []
      arcs = []
      circles = []

      model.start_operation('秒筑临时提取DWG', true)
      begin
        import_opts = {
          :merge_coplanar_faces => false,
          :orient_faces_consistently => false,
          :preserve_origin => false,
          :show_summary => false
        }
        ok = model.import(file_path, import_opts)
        unless ok
          raise 'SketchUp 导入 DWG 失败，请检查文件是否损坏或版本过高（建议存为 AutoCAD 2010~2018 DWG/DXF）。'
        end

        added = model.active_entities.to_a - before_entities
        seen_curves = {}
        collect_entities(added, Geom::Transformation.new, '0', '', segments, arcs, circles, seen_curves, 0)
      ensure
        # 彻底回滚导入操作，不污染用户当前模型、图层与撤销栈
        model.abort_operation
      end

      {
        segments: segments,
        arcs: arcs,
        circles: circles,
        texts: []
      }
    end

    def collect_entities(entities, tr, inherited_layer, inherited_block, segments, arcs, circles, seen_curves, depth)
      return if depth > 8

      entities.each do |ent|
        next unless ent.valid?

        layer_name = (ent.layer && ent.layer.name && ent.layer.name != 'Untagged' && ent.layer.name != 'Layer0') ? ent.layer.name : inherited_layer

        if ent.is_a?(Sketchup::Group)
          collect_entities(ent.entities, tr * ent.transformation, layer_name, ent.name.to_s, segments, arcs, circles, {}, depth + 1)
        elsif ent.is_a?(Sketchup::ComponentInstance)
          blk_name = ent.definition ? ent.definition.name.to_s : inherited_block
          collect_entities(ent.definition.entities, tr * ent.transformation, layer_name, blk_name, segments, arcs, circles, {}, depth + 1)
        elsif ent.is_a?(Sketchup::Edge)
          curve = ent.curve
          if curve.is_a?(Sketchup::ArcCurve) && !seen_curves[curve]
            seen_curves[curve] = true
            center = curve.center.transform(tr)
            radius_mm = curve.radius.to_mm * scale_factor(tr)
            is_full_circle = curve.respond_to?(:end_angle) && curve.respond_to?(:start_angle) &&
                             ((curve.end_angle - curve.start_angle).abs >= Math::PI * 1.95)
            if is_full_circle
              circles << {
                cx: center.x.to_mm.round(2),
                cy: center.y.to_mm.round(2),
                r: radius_mm.round(2),
                layer: layer_name,
                block: inherited_block
              }
            else
              # 计算圆弧起止角
              v1 = curve.vertices.first.position.transform(tr) - center
              v2 = curve.vertices.last.position.transform(tr) - center
              a1 = Math.atan2(v1.y, v1.x) * 180.0 / Math::PI
              a2 = Math.atan2(v2.y, v2.x) * 180.0 / Math::PI
              arcs << {
                cx: center.x.to_mm.round(2),
                cy: center.y.to_mm.round(2),
                r: radius_mm.round(2),
                startAngle: a1.round(2),
                endAngle: a2.round(2),
                layer: layer_name,
                block: inherited_block
              }
            end
          end

          p1 = ent.start.position.transform(tr)
          p2 = ent.end.position.transform(tr)
          dx = (p2.x - p1.x).to_mm
          dy = (p2.y - p1.y).to_mm
          next if Math.hypot(dx, dy) < 1.0

          segments << {
            x1: p1.x.to_mm.round(2),
            y1: p1.y.to_mm.round(2),
            x2: p2.x.to_mm.round(2),
            y2: p2.y.to_mm.round(2),
            layer: layer_name,
            block: inherited_block
          }
        end
      end
    end

    def scale_factor(tr)
      vx = Geom::Vector3d.new(1, 0, 0).transform(tr)
      vx.length
    end
  end
end
