# encoding: UTF-8
# 秒筑 (SnapBuild) v0.3 - SketchUp 2027 参数化三维户型实体生成器
# 核心升级：
# 1. 全屋墙体（含门窗过梁/窗下墙）在底面合并为一体流形实心体，再用原生 C++ Solid Tools 精准掏洞，
#    彻底消除门上方与窗户上下的所有竖线与顶面切缝，整墙一体光滑无缝！
# 2. 全面支持家装三大窗型同户型混搭：普通窗 (normal) / 落地窗 (floor) / 飘窗 (bay，含台座/石材台面/侧墙/顶板)

require 'json'
require_relative 'wall_solids'
require_relative 'bay_window'

module SnapBuild
  module Builder
    ATTR_DICT = 'SnapBuild'.freeze
    ATTR_JSON = 'schema_json'.freeze
    ATTR_VER  = 'schema_version'.freeze

    TAG_SPECS = {
      wall:         { name: '墙体',     color: [217, 130, 54] },
      floor:        { name: '地面',     color: [196, 102, 34] },
      ceiling:      { name: '天花',     color: [148, 125, 186] },
      ceiling_trim: { name: '吊顶造型', color: [108, 154, 188] },
      light:        { name: '灯具',     color: [234, 179, 8] },
      door:         { name: '门',       color: [224, 134, 178] },
      window:       { name: '窗',       color: [112, 128, 56] }
    }.freeze

    MAT_SPECS = {
      wall:         { name: 'SB_墙体米白',   color: [221, 214, 201], alpha: 1.0 },
      floor:        { name: 'SB_室内地面',   color: [214, 199, 178], alpha: 1.0 },
      ceiling:      { name: 'SB_天花封板',   color: [232, 227, 218], alpha: 1.0 },
      ceil_gypsum:  { name: 'SB_吊顶石膏白', color: [246, 244, 240], alpha: 1.0 },
      ceil_eyelid:  { name: 'SB_双眼皮错层', color: [238, 234, 226], alpha: 1.0 },
      ceil_grid:    { name: 'SB_铝扣板吊顶', color: [236, 239, 242], alpha: 1.0 },
      ceil_curtain: { name: 'SB_窗帘盒立板', color: [242, 239, 233], alpha: 1.0 },
      light_strip:  { name: 'SB_暖光灯带',   color: [255, 224, 138], alpha: 1.0 },
      light_trim:   { name: 'SB_筒灯深框',   color: [56, 56, 62],    alpha: 1.0 },
      light_glow:   { name: 'SB_筒灯发光面', color: [255, 244, 204], alpha: 1.0 },
      bay_stone:    { name: 'SB_飘窗石材',   color: [240, 237, 232], alpha: 1.0 },
      door_frame:   { name: 'SB_木门套',     color: [107, 74, 47],   alpha: 1.0 },
      door_leaf:    { name: 'SB_木门扇',     color: [143, 98, 61],   alpha: 1.0 },
      win_frame:    { name: 'SB_窗框深灰',   color: [63, 63, 70],    alpha: 1.0 },
      win_glass:    { name: 'SB_窗玻璃',     color: [147, 197, 253], alpha: 0.42 }
    }.freeze

    module_function

    def ensure_tags(model)
      layers = model.layers
      result = {}
      TAG_SPECS.each do |key, spec|
        if layers[spec[:name]]
          result[key] = layers[spec[:name]]
          next
        end
        tag = layers.add(spec[:name])
        begin
          tag.color = Sketchup::Color.new(*spec[:color]) if tag.respond_to?(:color=)
        rescue StandardError
          nil
        end
        result[key] = tag
      end
      result
    end

    def ensure_materials(model)
      mats = model.materials
      result = {}
      MAT_SPECS.each do |key, spec|
        if mats[spec[:name]]
          result[key] = mats[spec[:name]]
          next
        end
        mat = mats.add(spec[:name])
        mat.color = Sketchup::Color.new(*spec[:color])
        mat.alpha = spec[:alpha] if spec[:alpha] < 1.0
        result[key] = mat
      end
      result
    end

    def transaction(model, title)
      raise '未能开始建模操作' unless model.start_operation(title, true)
      begin
        result = yield
        model.commit_operation
        result
      rescue StandardError
        model.abort_operation
        raise
      end
    end

    def create_house_definition(model, schema, options = {})
      base_name = sanitize_name(schema['sourceName'] || '秒筑户型')
      defn = model.definitions.add(base_name)
      populate_definition!(model, defn, schema, options)
      defn
    end

    def update_house_definition!(model, defn, schema, options = {})
      owned = TAG_SPECS.values.map { |spec| spec[:name] }
      previous = defn.entities.grep(Sketchup::Group).select do |group|
        owned.include?(group.layer.name) && (group.name == group.layer.name || group.name.end_with?('_飘窗结构'))
      end
      raise '未找到原有墙体，请检查名称与标记' unless previous.any? { |group| group.name == '墙体' }
      # Build first. Keep unrelated groups and loose geometry in the definition.
      populate_definition!(model, defn, schema, options)
      defn.entities.erase_entities(previous)
      defn
    end

    def populate_definition!(model, defn, schema, options = {})
      raise '层高超出 2200–4500 mm' unless (2200..4500).cover?(schema.fetch('params').fetch('floorHeight').to_f)
      tags = ensure_tags(model)
      mats = ensure_materials(model)

      params  = schema['params'] || {}
      floor_h = (params['floorHeight'] || 2800).to_f
      door_h  = (params['doorHeight'] || 2100).to_f
      sill_h  = (params['sillHeight'] || 900).to_f
      win_h   = (params['windowHeight'] || 1500).to_f
      ceil_t  = (params['ceilingThickness'] || 240).to_f

      ents = defn.entities
      floor_group        = ents.add_group; floor_group.name        = '地面';     floor_group.layer        = tags[:floor]
      ceiling_group      = ents.add_group; ceiling_group.name      = '天花';     ceiling_group.layer      = tags[:ceiling]
      door_group         = ents.add_group; door_group.name         = '门';       door_group.layer         = tags[:door]
      window_group       = ents.add_group; window_group.name       = '窗';       window_group.layer       = tags[:window]

      # 1. 地面与天花封板
      outer_poly = schema['outerPolygon'] || []
      raise '户型缺少外轮廓' if outer_poly.length < 3
      add_slab(floor_group.entities, outer_poly, -20.0, 0.0, mats[:floor])
      add_slab(ceiling_group.entities, outer_poly, floor_h, floor_h + ceil_t, mats[:ceiling]) if ceil_t > 5.0

      WallSolids.check!(floor_group, '地面')
      WallSolids.check!(ceiling_group, '天花封板') if ceil_t > 5.0
      wall_polys = schema['wallPolygons'] || []
      openings   = schema['openings'] || []

      wall_group = WallSolids.build(ents, wall_polys, openings, floor_h, tags[:wall], mats[:wall])
      bay_structures = []

      openings.each do |op|
        mx    = op['cx'].to_f
        my    = op['cy'].to_f
        angle = (op['angle'] || 0).to_f
        op_w  = op['width'].to_f
        thick = (op['thickness'] || 240).to_f
        ov    = op['override'] || {}
        next if op_w < 100.0

        if op['type'] == 'door'
          eff_h = [[ov['doorHeight'] ? ov['doorHeight'].to_f : door_h, 600.0].max, floor_h - 20.0].min
          wall_group = WallSolids.cut(ents, wall_group, op, -40.0, eff_h, tags[:wall], mats[:wall])
          add_door_assembly(door_group.entities, mx, my, angle, op_w, thick, eff_h, mats, tags[:door], op['label'])
        else
          wtype = (ov['windowType'] || op['windowType'] || 'normal').to_s
          eff_sill = ov['sillHeight'] ? ov['sillHeight'].to_f : (wtype == 'floor' ? 0.0 : (wtype == 'bay' ? 500.0 : sill_h))
          eff_sill = [[eff_sill, wtype == 'bay' ? 50.0 : 0.0].max, floor_h - 300.0].min

          default_wh = wtype == 'floor' ? [floor_h - 250.0, 1800.0].max : (wtype == 'bay' ? 1800.0 : win_h)
          eff_wh = ov['windowHeight'] ? ov['windowHeight'].to_f : default_wh
          eff_wh = [[eff_wh, 250.0].max, floor_h - eff_sill - 20.0].min

          # 落地窗向下切穿地面；飘窗向下多切 25mm 留出石材飘窗台板槽位（彻底消除台板与窗下墙 Z-fighting 重面！）
          cut_z0 = if eff_sill <= 5.0
                     -40.0
                   elsif wtype == 'bay' && eff_sill >= 30.0
                     eff_sill - 25.0
                   else
                     eff_sill
                   end
          cut_z1 = eff_sill + eff_wh

          wall_group = WallSolids.cut(ents, wall_group, op, cut_z0, cut_z1, tags[:wall], mats[:wall])

          if wtype == 'bay'
            bay_depth = [[(ov['bayDepth'] || 600).to_f, 250.0].max, 1100.0].min
            out_sign  = (ov['bayOutward'] || op['outwardSign'] || 1).to_f >= 0 ? 1.0 : -1.0
            bay_structures << {
              mx: mx, my: my, angle: angle, op_w: op_w, thick: thick,
              sill: eff_sill, wh: eff_wh, floor_h: floor_h,
              glazed: Array(options['glazed']).include?(op['id']),
              bay_depth: bay_depth, out_sign: out_sign, label: op['label']
            }
          else
            add_window_assembly(window_group.entities, mx, my, angle, op_w, eff_sill, eff_wh, mats, tags[:window], op['label'], wtype)
          end
        end
      end

      # 4. 为飘窗生成外挑墙体底座、两侧侧壁、顶封板（独立同标记）与外沿飘窗台面+窗框
      bay_structures.each do |b|
        BayWindow.build(ents, window_group, b, mats, tags)
      end

      # 5. 最终强力清理墙体所有共面多余分界边与统一材质
      if wall_group && wall_group.valid?
        clean_coplanar_edges!(wall_group.entities)
        wall_group.entities.grep(Sketchup::Face).each do |f|
          next unless f.valid?

          f.material = mats[:wall] if f.material.nil?
          f.back_material = mats[:wall] if f.back_material.nil?
        end
        wall_group.name = '墙体'
        wall_group.layer = tags[:wall]
      end

      WallSolids.check!(wall_group, '完成开洞后')
      # 6. 生成参数化吊顶造型与筒灯/主灯（独立于建筑楼板「天花」标记，方便单独显隐与深化）
      if options.fetch('trim', true)
        ceiling_trim_group = ents.add_group
        ceiling_trim_group.name = '吊顶造型'
        ceiling_trim_group.layer = tags[:ceiling_trim]
        light_group = ents.add_group
        light_group.name = '灯具'
        light_group.layer = tags[:light]
        build_ceiling_zones!(ceiling_trim_group, light_group, schema, floor_h, mats, tags)
      end

      defn.set_attribute(ATTR_DICT, ATTR_VER, schema['schemaVersion'] || '2.2')
      defn.set_attribute(ATTR_DICT, ATTR_JSON, JSON.generate(schema))
    end

    # ---------------- 吊顶造型与灯具三维实体生成器 (v0.4) ----------------
    def build_ceiling_zones!(ceiling_trim_group, light_group, schema, floor_h, mats, tags)
      ceilings = schema['ceilings'] || []
      return if ceilings.empty?

      z_top = floor_h - 1.0 # 相对楼板底面微退 1mm，彻底避免与「天花」楼板底面产生 Z-fighting 重面

      ceilings.each do |zone|
        poly = zone['polygon']
        next unless poly && poly.length >= 3

        style = (zone['style'] || 'flat').to_s
        if style == 'open'
          add_zone_lights(light_group, zone, floor_h, mats, tags)
          next
        end

        drop_h = [[(zone['dropHeight'] || 240).to_f, 30.0].max, floor_h - 1800.0].min
        next if drop_h < 25.0

        holes  = (zone['holes'] || []).select { |h| h && h.length >= 3 }
        edge_w = [[(zone['edgeWidth'] || 360).to_f, 120.0].max, 1200.0].min
        step_h = [[(zone['eyelidStep'] || 40).to_f, 15.0].max, [drop_h - 30.0, 120.0].min].min
        cove_d = [[(zone['coveDepth'] || 80).to_f, 40.0].max, 220.0].min
        has_strip = zone['hasLightStrip'] == true

        z_bot = floor_h - drop_h
        zgrp = ceiling_trim_group.entities.add_group
        zgrp.name = "#{zone['label'] || zone['id']}_#{style}"
        zgrp.layer = tags[:ceiling_trim]

        case style
        when 'flat'
          add_slab_with_holes(zgrp.entities, poly, holes, z_bot, z_top, mats[:ceil_gypsum])

        when 'double_eyelid'
          # 双眼皮边吊：上层全宽边吊环 + 下层错台阶梯环（视觉清晰的双阶立体层次，零重面）
          inner_holes = holes.empty? ? [inset_polygon_mm(poly, edge_w)].compact : holes
          if inner_holes.empty?
            add_slab_with_holes(zgrp.entities, poly, [], z_bot, z_top, mats[:ceil_gypsum])
          else
            z_mid = z_bot + step_h
            add_slab_with_holes(zgrp.entities, poly, inner_holes, z_mid, z_top, mats[:ceil_gypsum]) if z_top - z_mid > 10.0
            outer_step_holes = if holes.empty?
                                 [inset_polygon_mm(poly, [edge_w - 45.0, 80.0].max)].compact
                               else
                                 holes.map { |h| inset_polygon_mm(h, -45.0) }.compact
                               end
            lower_holes = outer_step_holes.empty? ? inner_holes : outer_step_holes
            add_slab_with_holes(zgrp.entities, poly, lower_holes, z_bot, z_mid, mats[:ceil_eyelid])
          end

        when 'recessed_cove'
          # 回字跌级反光灯槽：上层主体边吊 + 下层向内探出反光托檐 + 暗藏暖光 LED 灯带
          inner_holes = holes.empty? ? [inset_polygon_mm(poly, edge_w)].compact : holes
          if inner_holes.empty?
            add_slab_with_holes(zgrp.entities, poly, [], z_bot, z_top, mats[:ceil_gypsum])
          else
            lip_t = [35.0, drop_h * 0.35].min
            z_lip_top = z_bot + lip_t
            add_slab_with_holes(zgrp.entities, poly, inner_holes, z_lip_top, z_top, mats[:ceil_gypsum]) if z_top - z_lip_top > 10.0

            cove_holes = inner_holes.map { |h| inset_polygon_mm(h, cove_d) }.compact
            add_slab_with_holes(zgrp.entities, poly, cove_holes.empty? ? inner_holes : cove_holes, z_bot, z_lip_top, mats[:ceil_gypsum])

            if has_strip && !cove_holes.empty?
              strip_inner = inner_holes.map { |h| inset_polygon_mm(h, [cove_d * 0.45, 22.0].max) }.compact
              unless strip_inner.empty?
                strip_grp = zgrp.entities.add_group
                strip_grp.name = "#{zone['label']}_暖光灯带"
                strip_grp.layer = tags[:light]
                inner_holes.each_with_index do |ih, i|
                  sh = strip_inner[i]
                  next unless sh && sh.length >= 3

                  add_slab_with_holes(strip_grp.entities, ih, [sh], z_lip_top, z_lip_top + 14.0, mats[:light_strip])
                end
              end
            end
          end

        when 'curtain_box'
          # 暗藏窗帘盒：顶部封板 35mm + 周边围合立挡，中间掏空留出窗帘轨道空间
          top_t = [35.0, drop_h * 0.3].min
          add_slab_with_holes(zgrp.entities, poly, holes, z_top - top_t, z_top, mats[:ceil_curtain])
          cavity = inset_polygon_mm(poly, 32.0)
          if cavity && cavity.length >= 3 && (z_top - top_t) - z_bot > 20.0
            add_slab_with_holes(zgrp.entities, poly, [cavity], z_bot, z_top - top_t, mats[:ceil_curtain])
          elsif (z_top - top_t) - z_bot > 20.0
            add_slab_with_holes(zgrp.entities, poly, holes, z_bot, z_top - top_t, mats[:ceil_curtain])
          end

        when 'grid_panel'
          # 厨卫集成吊顶/铝扣板：平顶实体 + 底面 300x600mm 分格线
          add_slab_with_holes(zgrp.entities, poly, holes, z_bot, z_top, mats[:ceil_grid])
          add_ceiling_grid_lines(zgrp.entities, poly, holes, z_bot - 0.5, 300.0, 600.0)

        else
          add_slab_with_holes(zgrp.entities, poly, holes, z_bot, z_top, mats[:ceil_gypsum])
        end

        clean_coplanar_edges!(zgrp.entities)

        add_zone_lights(light_group, zone, z_bot, mats, tags) unless style == 'curtain_box'
      end
    end

    def add_zone_lights(light_group, zone, z_bot, mats, tags)
      render_lights = zone['renderLights'] || zone['lights'] || []
      return if zone['lightMode'] == 'none' || render_lights.empty?

      render_lights.each_with_index do |lt, idx|
        lx = lt['cx'].to_f
        ly = lt['cy'].to_f
        lr = [[(lt['r'] || 45).to_f, 25.0].max, 260.0].min
        ltype = (lt['type'] || 'downlight').to_s
        add_ceiling_light_fixture(light_group.entities, lx, ly, z_bot, lr, ltype, mats, tags[:light], "#{zone['label']}_灯#{idx + 1}")
      end
    end

    def add_slab_with_holes(entities, outer_poly, holes, z_bot_mm, z_top_mm, material)
      h = z_top_mm - z_bot_mm
      return if h <= 1.0 || outer_poly.length < 3

      outer_pts = outer_poly.map { |p| Geom::Point3d.new(p[0].to_f.mm, p[1].to_f.mm, z_bot_mm.mm) }
      outer_face = entities.add_face(outer_pts)
      return unless outer_face && outer_face.valid?

      (holes || []).each do |hole|
        next unless hole && hole.length >= 3

        h_pts = hole.map { |p| Geom::Point3d.new(p[0].to_f.mm, p[1].to_f.mm, z_bot_mm.mm) }
        h_face = entities.add_face(h_pts)
        h_face.erase! if h_face && h_face.valid? && h_face != outer_face
      end

      return unless outer_face.valid?

      outer_face.reverse! if outer_face.normal.z < 0
      outer_face.material = material
      outer_face.back_material = material
      outer_face.pushpull(h.mm)
    rescue StandardError
      nil
    end

    def add_ceiling_grid_lines(entities, poly, holes, z_mm, step_x, step_y)
      xs = poly.map { |p| p[0].to_f }
      ys = poly.map { |p| p[1].to_f }
      min_x, max_x = xs.min, xs.max
      min_y, max_y = ys.min, ys.max

      x = min_x + step_x
      while x < max_x - 30.0
        y = min_y + 15.0
        while y < max_y - 30.0
          y2 = [y + step_y, max_y - 15.0].min
          mid_y = (y + y2) * 0.5
          if point_in_poly_with_holes?(x, mid_y, poly, holes)
            entities.add_line(Geom::Point3d.new(x.mm, y.mm, z_mm.mm), Geom::Point3d.new(x.mm, y2.mm, z_mm.mm))
          end
          y += step_y
        end
        x += step_x
      end

      y = min_y + step_y
      while y < max_y - 30.0
        x = min_x + 15.0
        while x < max_x - 30.0
          x2 = [x + step_x, max_x - 15.0].min
          mid_x = (x + x2) * 0.5
          if point_in_poly_with_holes?(mid_x, y, poly, holes)
            entities.add_line(Geom::Point3d.new(x.mm, y.mm, z_mm.mm), Geom::Point3d.new(x2.mm, y.mm, z_mm.mm))
          end
          x += step_x
        end
        y += step_y
      end
    rescue StandardError
      nil
    end

    def add_ceiling_light_fixture(parent_entities, cx_mm, cy_mm, z_bot_mm, r_mm, ltype, mats, tag, label)
      grp = parent_entities.add_group
      grp.name = label
      grp.layer = tag
      ents = grp.entities

      center_top = Geom::Point3d.new(cx_mm.mm, cy_mm.mm, (z_bot_mm - 1.0).mm)
      normal = Geom::Vector3d.new(0, 0, -1)

      if ltype == 'pendant'
        # 吸顶/主灯圆盘（厚 35mm）
        outer_edges = ents.add_circle(center_top, normal, r_mm.mm, 24)
        face = ents.add_face(outer_edges)
        if face && face.valid?
          face.material = mats[:light_glow]
          face.back_material = mats[:light_glow]
          face.pushpull(35.mm)
        end
      else
        # 内嵌无主灯筒灯：外窄框 + 内暖白发光芯
        outer_edges = ents.add_circle(center_top, normal, r_mm.mm, 20)
        outer_face = ents.add_face(outer_edges)
        if outer_face && outer_face.valid?
          outer_face.material = mats[:light_trim]
          outer_face.back_material = mats[:light_trim]
          outer_face.pushpull(8.mm)
        end

        inner_center = Geom::Point3d.new(cx_mm.mm, cy_mm.mm, (z_bot_mm - 9.5).mm)
        inner_edges = ents.add_circle(inner_center, normal, (r_mm * 0.72).mm, 20)
        inner_face = ents.add_face(inner_edges)
        if inner_face && inner_face.valid?
          inner_face.material = mats[:light_glow]
          inner_face.back_material = mats[:light_glow]
        end
      end
    rescue StandardError
      nil
    end

    def poly_signed_area_mm(pts)
      a = 0.0
      n = pts.length
      n.times do |i|
        p1 = pts[i]
        p2 = pts[(i + 1) % n]
        a += p1[0].to_f * p2[1].to_f - p2[0].to_f * p1[1].to_f
      end
      a * 0.5
    end

    def point_in_poly_mm?(px, py, poly)
      inside = false
      n = poly.length
      j = n - 1
      n.times do |i|
        xi = poly[i][0].to_f; yi = poly[i][1].to_f
        xj = poly[j][0].to_f; yj = poly[j][1].to_f
        if ((yi > py) != (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi + 1e-12) + xi)
          inside = !inside
        end
        j = i
      end
      inside
    end

    def point_in_poly_with_holes?(px, py, poly, holes)
      return false unless point_in_poly_mm?(px, py, poly)

      (holes || []).each { |h| return false if point_in_poly_mm?(px, py, h) }
      true
    end

    def inset_polygon_mm(poly, inset_mm)
      return nil unless poly && poly.length >= 3

      pts = poly.map { |p| [p[0].to_f, p[1].to_f] }
      pts.reverse! if poly_signed_area_mm(pts) < 0
      orig_area = poly_signed_area_mm(pts).abs
      lines = []
      n = pts.length

      n.times do |i|
        a = pts[i]
        b = pts[(i + 1) % n]
        dx = b[0] - a[0]; dy = b[1] - a[1]
        len = Math.hypot(dx, dy)
        next if len < 1e-3

        nx = -dy / len; ny = dx / len
        lines << { x1: a[0] + nx * inset_mm, y1: a[1] + ny * inset_mm, dx: dx / len, dy: dy / len }
      end
      return nil if lines.length < 3

      out = []
      m = lines.length
      m.times do |i|
        l1 = lines[(i - 1 + m) % m]
        l2 = lines[i]
        det = l1[:dx] * l2[:dy] - l1[:dy] * l2[:dx]
        if det.abs < 1e-5
          out << [l2[:x1].round(1), l2[:y1].round(1)]
        else
          rx = l2[:x1] - l1[:x1]; ry = l2[:y1] - l1[:y1]
          t = (rx * l2[:dy] - ry * l2[:dx]) / det
          out << [(l1[:x1] + l1[:dx] * t).round(1), (l1[:y1] + l1[:dy] * t).round(1)]
        end
      end

      return nil if out.length < 3

      new_area = poly_signed_area_mm(out).abs
      return nil if inset_mm > 0 && (new_area < 120_000.0 || new_area >= orig_area * 0.98)

      xs = out.map { |p| p[0] }; ys = out.map { |p| p[1] }
      return nil if (xs.max - xs.min) < 220.0 || (ys.max - ys.min) < 220.0

      if inset_mm > 0
        inside_cnt = out.count { |p| point_in_poly_mm?(p[0], p[1], pts) }
        if inside_cnt < (out.length * 0.75).ceil
          oxs = pts.map { |p| p[0] }; oys = pts.map { |p| p[1] }
          rx0 = oxs.min + inset_mm; rx1 = oxs.max - inset_mm
          ry0 = oys.min + inset_mm; ry1 = oys.max - inset_mm
          if rx1 - rx0 >= 360.0 && ry1 - ry0 >= 360.0
            rect = [[rx0.round(1), ry0.round(1)], [rx1.round(1), ry0.round(1)], [rx1.round(1), ry1.round(1)], [rx0.round(1), ry1.round(1)]]
            return rect if rect.all? { |p| point_in_poly_mm?(p[0], p[1], pts) }
          end
          return nil
        end
      end

      out
    end

    def add_flat_rect(entities, cx_mm, cy_mm, z_mm, length_mm, width_mm, angle_rad)
      hl = length_mm * 0.5
      hw = width_mm * 0.5
      cos_a = Math.cos(angle_rad)
      sin_a = Math.sin(angle_rad)
      local_pts = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]]
      pts = local_pts.map do |lx, ly|
        wx = cx_mm + lx * cos_a - ly * sin_a
        wy = cy_mm + lx * sin_a + ly * cos_a
        Geom::Point3d.new(wx.mm, wy.mm, z_mm.mm)
      end
      entities.add_face(pts)
    rescue StandardError
      nil
    end

    def clean_coplanar_edges!(entities)
      to_erase = []
      entities.grep(Sketchup::Edge).each do |edge|
        next unless edge.valid?
        next unless edge.faces.length == 2

        f1, f2 = edge.faces
        next unless f1.normal.dot(f2.normal) > 0.9999999
        plane = f1.plane
        next unless f2.vertices.all? { |v| v.position.distance_to_plane(plane) < 1e-4 }

        to_erase << edge
      end
      entities.erase_entities(to_erase) unless to_erase.empty?
    rescue StandardError
      nil
    end

    def build_wireframe_points(schema)
      pts = []
      params  = schema['params'] || {}
      floor_h = (params['floorHeight'] || 2800).to_f
      ceil_t  = (params['ceilingThickness'] || 240).to_f
      top_h   = floor_h + ceil_t

      (schema['wallPolygons'] || []).each do |wp|
        poly = wp['polygon']
        next unless poly && poly.length >= 3

        poly.each_with_index do |a, i|
          b = poly[(i + 1) % poly.length]
          p0 = Geom::Point3d.new(a[0].to_f.mm, a[1].to_f.mm, 0)
          p1 = Geom::Point3d.new(b[0].to_f.mm, b[1].to_f.mm, 0)
          p2 = Geom::Point3d.new(a[0].to_f.mm, a[1].to_f.mm, floor_h.mm)
          p3 = Geom::Point3d.new(b[0].to_f.mm, b[1].to_f.mm, floor_h.mm)
          pts.push(p0, p1, p2, p3, p0, p2)
        end
      end

      outer = schema['outerPolygon'] || []
      if outer.length >= 3
        outer.each_with_index do |pt, i|
          nxt = outer[(i + 1) % outer.length]
          pts.push(
            Geom::Point3d.new(pt[0].to_f.mm, pt[1].to_f.mm, top_h.mm),
            Geom::Point3d.new(nxt[0].to_f.mm, nxt[1].to_f.mm, top_h.mm)
          )
        end
      end

      pts
    end

    def snapbuild_instance?(entity)
      return false unless entity.is_a?(Sketchup::ComponentInstance) && entity.valid?

      defn = entity.definition
      return false unless defn && defn.valid?

      !defn.get_attribute(ATTR_DICT, ATTR_JSON).nil?
    end

    def read_schema_json(entity)
      return nil unless snapbuild_instance?(entity)

      entity.definition.get_attribute(ATTR_DICT, ATTR_JSON)
    end

    def add_slab(entities, polygon_mm, z_bot_mm, z_top_mm, material)
      h = z_top_mm - z_bot_mm
      return if h <= 1.0 || polygon_mm.length < 3

      pts = polygon_mm.map { |p| Geom::Point3d.new(p[0].to_f.mm, p[1].to_f.mm, z_bot_mm.mm) }
      face = entities.add_face(pts)
      return unless face && face.valid?

      face.reverse! if face.normal.z < 0
      face.material = material
      face.back_material = material
      face.pushpull(h.mm)
    rescue StandardError
      nil
    end

    def add_oriented_box(entities, cx_mm, cy_mm, z_bot_mm, length_mm, width_mm, height_mm, angle_rad, material)
      return if length_mm <= 1.0 || width_mm <= 1.0 || height_mm <= 1.0

      hl = length_mm * 0.5
      hw = width_mm * 0.5
      cos_a = Math.cos(angle_rad)
      sin_a = Math.sin(angle_rad)

      local_pts = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]]
      pts = local_pts.map do |lx, ly|
        wx = cx_mm + lx * cos_a - ly * sin_a
        wy = cy_mm + lx * sin_a + ly * cos_a
        Geom::Point3d.new(wx.mm, wy.mm, z_bot_mm.mm)
      end

      face = entities.add_face(pts)
      return unless face && face.valid?

      face.reverse! if face.normal.z < 0
      face.material = material
      face.back_material = material
      face.pushpull(height_mm.mm)
    rescue StandardError
      nil
    end

    def add_door_assembly(parent_entities, mx, my, angle, width_mm, thick_mm, height_mm, mats, tag, label)
      grp = parent_entities.add_group
      grp.name = label.to_s
      grp.layer = tag
      ents = grp.entities

      frame_t = 45.0
      frame_d = thick_mm + 20.0
      add_local_box(ents, -width_mm * 0.5 + frame_t * 0.5, 0, 0, frame_t, frame_d, height_mm, mats[:door_frame])
      add_local_box(ents,  width_mm * 0.5 - frame_t * 0.5, 0, 0, frame_t, frame_d, height_mm, mats[:door_frame])
      add_local_box(ents,  0, 0, height_mm - frame_t, width_mm, frame_d, frame_t, mats[:door_frame])
      add_local_box(ents,  0, 0, 0, [width_mm - frame_t * 2, 50.0].max, 45.0, [height_mm - frame_t, 50.0].max, mats[:door_leaf])

      tr = Geom::Transformation.translation(Geom::Point3d.new(mx.mm, my.mm, 0)) *
           Geom::Transformation.rotation(ORIGIN, Z_AXIS, angle)
      grp.transform!(tr)
    end

    def add_window_assembly(parent_entities, mx, my, angle, width_mm, sill_mm, height_mm, mats, tag, label, wtype = 'normal')
      grp = parent_entities.add_group
      grp.name = label.to_s
      grp.layer = tag
      ents = grp.entities

      f_t = 45.0
      f_d = 75.0
      add_local_box(ents, 0, 0, 0, width_mm, f_d, f_t, mats[:win_frame])
      add_local_box(ents, 0, 0, height_mm - f_t, width_mm, f_d, f_t, mats[:win_frame])
      add_local_box(ents, -width_mm * 0.5 + f_t * 0.5, 0, f_t, f_t, f_d, [height_mm - f_t * 2, 20.0].max, mats[:win_frame])
      add_local_box(ents,  width_mm * 0.5 - f_t * 0.5, 0, f_t, f_t, f_d, [height_mm - f_t * 2, 20.0].max, mats[:win_frame])

      # 按窗宽与窗型自动分格加竖梃（宽落地窗/大飘窗 3 格，普通宽窗 2 格）
      if width_mm > 2200.0
        [-width_mm / 6.0, width_mm / 6.0].each do |mx_mull|
          add_local_box(ents, mx_mull, 0, f_t, 36.0, 65.0, [height_mm - f_t * 2, 20.0].max, mats[:win_frame])
        end
      elsif width_mm > 1100.0
        add_local_box(ents, 0, 0, f_t, 36.0, 65.0, [height_mm - f_t * 2, 20.0].max, mats[:win_frame])
      end

      # 落地窗高 > 2000mm 时可选加一条上部固定亮窗横梃（距顶 450mm），更有真实建筑感
      if wtype == 'floor' && height_mm >= 2100.0
        add_local_box(ents, 0, 0, height_mm - 450.0, [width_mm - f_t * 2, 50.0].max, 65.0, 36.0, mats[:win_frame])
      end

      add_local_box(ents, 0, 0, f_t, [width_mm - f_t * 2, 20.0].max, 14.0, [height_mm - f_t * 2, 20.0].max, mats[:win_glass])

      tr = Geom::Transformation.translation(Geom::Point3d.new(mx.mm, my.mm, sill_mm.mm)) *
           Geom::Transformation.rotation(ORIGIN, Z_AXIS, angle)
      grp.transform!(tr)
    end

    def add_local_box(entities, cx, cy, z_bot, len, wid, h, material)
      add_oriented_box(entities, cx, cy, z_bot, len, wid, h, 0.0, material)
    end

    def sanitize_name(name)
      base = File.basename(name.to_s, '.*').strip
      base.empty? ? '秒筑户型' : base
    end
  end
end
