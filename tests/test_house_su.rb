# encoding: UTF-8
# Run node tests/test_house.js <temp_dir> first. All changes are rolled back.
module SnapBuildHouseTest
  extend self

  def check(ok, message)
    raise message unless ok
  end

  def groups(definition)
    definition.entities.grep(Sketchup::Group).to_h { |g| [g.name, g] }
  end

  def probe(definition, data)
    wall = groups(definition).fetch('墙体')
    check(wall.manifold?, 'Non-solid wall')
    check(definition.entities.grep(Sketchup::Group).none? { |g| g.name.empty? }, 'Orphan solids')
    faces = wall.entities.grep(Sketchup::Face)
    inverse = wall.transformation.inverse
    count = 0
    data['openings'].each do |op|
      a = op['angle']
      window = op['type'] == 'window'
      ov = op['override'] || {}
      p = data['params']
      low = window ? ov.fetch('sillHeight', p['sillHeight']) : 0
      high = low + (window ? ov.fetch('windowHeight', p['windowHeight']) : ov.fetch('doorHeight',p['doorHeight']))
      high = [high, p['floorHeight'] - 20].min
      low -= 25 if ov['windowType'] == 'bay'
      points = [[low+10,false],[(low+high)/2,false],[high-10,false],[high+10,true]]
      points << [low-10,true] if low > 10
      points.each do |z,solid|
        [-0.4, 0, 0.4].each do |k|
          count += 1
          x = op['cx'] + k * op['width'] * Math.cos(a)
          y = op['cy'] + k * op['width'] * Math.sin(a)
          pt = Geom::Point3d.new(x.mm,y.mm,z.mm).transform(inverse)
          vec = Geom::Vector3d.new(-Math.sin(a),Math.cos(a),0).transform(inverse)
          hits = faces.count do |face|
            q = Geom.intersect_line_plane([pt,vec], face.plane)
            q && q.distance(pt).to_mm < op['thickness']/2.0 + 10 &&
              [Sketchup::Face::PointInside,Sketchup::Face::PointOnEdge,Sketchup::Face::PointOnVertex].include?(face.classify_point(q))
          end
          check(solid ? hits>=2 : hits==0, "#{op['id']} z=#{z} k=#{k} hits=#{hits}")
        end
      end
    end
    count
  end

  def repeated_arcs(model)
    d = model.definitions.add('TestArc')
    d.entities.add_arc(ORIGIN,X_AXIS,Z_AXIS,850.mm,0,Math::PI/2,12)
    parent = model.definitions.add('TestPlan')
    [0,3500].each { |x| parent.entities.add_instance(d,Geom::Transformation.translation([x.mm,0,0])) }
    arcs = []
    SnapBuild::CadBridge.collect_entities(parent.entities,Geom::Transformation.new,'0','',[],arcs,[],{},0)
    check(arcs.map { |a| a[:cx] }.sort == [0,3500], "Expected 2 arcs, got #{arcs.size}")
    arcs.size
  end

  def mixed_windows(model, data, definition)
    builder = SnapBuild::Builder
    first = model.entities.add_instance(definition, Geom::Transformation.translation([12000.mm,0,0]))
    other = model.entities.add_instance(definition, Geom::Transformation.new)
    first.make_unique
    copy = first.definition
    manual = copy.entities.add_group
    manual.name = 'Manual'
    manual.entities.add_line(ORIGIN, [1,0,0])
    windows = data['openings'].select { |o| o['type'] == 'window' }
    glazed, sealed, floor = windows.values_at(0,2,4)
    [glazed, sealed].each do |o|
      o['override'] = {'windowType'=>'bay','sillHeight'=>500,'windowHeight'=>1800,'bayDepth'=>600,'bayOutward'=>o['outwardSign']}
    end
    floor['override'] = {'windowType'=>'floor','sillHeight'=>0,'windowHeight'=>2400}
    result = []
    [1,-1].each do |sign|
      glazed['override']['bayOutward'] = sign
      opts = {'trim'=>false,'glazed'=>[glazed['id']]}
      builder.update_house_definition!(model,copy,data,opts)
      result << probe(copy,data)
      check(other.definition == definition && groups(definition).key?('灯具'), 'Sibling changed')
      check(manual.valid? && groups(copy)['Manual'] == manual, 'Manual group lost')
      check(!groups(copy).key?('灯具') && !groups(copy).key?('吊顶造型'), 'Unexpected ceiling trim')
      check(SnapBuild::BayWindow.glazed_ids(copy,data)==opts['glazed'], 'Glazing not recovered')
      bays = copy.entities.grep(Sketchup::Group).select { |g| g.name.end_with?('_飘窗结构') }
      check(bays.size == 2, 'Stale bay structure')
      [glazed,sealed].each do |w|
        parts = groups(bays.find { |g| g.name.start_with?(w['label']) })
        check(parts.size == (w==glazed ? 3 : 5), 'Invalid return walls')
        check(parts.values.all?(&:manifold?), 'Non-solid bay')
        stone = parts.fetch(w['label'] + '_飘窗石材台板')
        check((stone.bounds.depth.to_mm-25).abs<0.01,'Stone thickness')
        c = parts['底板'].bounds.center
        offset = (c.y.to_mm - w['cy'])*Math.cos(w['angle']) - (c.x.to_mm - w['cx'])*Math.sin(w['angle'])
        check((offset*w['override']['bayOutward'] - 300 - w['thickness']/2.0).abs<0.01, 'Wrong projection')
      end
    end
    result
  end

  def rollback
    m = Sketchup.active_model
    raise 'Busy' if m.active_path || m.tools.active_tool_name != 'SelectionTool'
    before = [m.definitions.size, m.entities.size]
    begin
      SnapBuild::Builder.transaction(m,'Check rollback') do
        m.definitions.add('SnapBuild rollback test')
        raise 'Expected failure'
      end
    rescue RuntimeError => error
      raise unless error.message == 'Expected failure'
    end
    check(before == [m.definitions.size, m.entities.size], 'Rollback failed')
    true
  end

  def run(dir, name)
    m = Sketchup.active_model
    raise 'Busy' if m.active_path || m.tools.active_tool_name != 'SelectionTool'
    state = -> { [m.entities.map(&:persistent_id),m.definitions.size,m.materials.size,m.layers.size,m.selection.map(&:persistent_id)] }
    before = state.call
    m.start_operation('SnapBuild isolated tests',true)
    begin
      if name == 'arcs'
        result = repeated_arcs(m)
      else
        data = JSON.parse(File.read(File.join(dir,"#{name.split('-').first}-041.json")))
        data['wallPolygons'].reverse! if name.end_with?('-reverse')
        d = SnapBuild::Builder.create_house_definition(m,data)
        lights = groups(d).fetch('灯具').entities.grep(Sketchup::Group).map(&:name)
        data['ceilings'].each do |zone|
          zone.fetch('renderLights').each_index do |i|
            check(lights.include?("#{zone['label']}_灯#{i+1}"), 'Missing fixture')
          end
        end
        result = name.end_with?('-mixed') ? mixed_windows(m,data,d) : probe(d,data)
      end
    ensure
      m.abort_operation
      check(before == state.call, 'Test state changed')
    end
    result
  end
end
