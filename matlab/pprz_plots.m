function list = pprz_plots(flights)
%PPRZ_PLOTS The plots pprz_plot and pprz_view offer, as a struct array with
%   name (for pprz_plot), group, title, needs (messages, or 'MESSAGE.field' for a field newer logs added; any one is
%   enough, 'A+B' needs both) and fn (called as fn(f.data, f)).
%   Add a plot by writing plotters/plot_xxx.m and a line here.
%   pprz_plots(flights) (one flight, or a struct or cell array) adds a plot per module specific message of those
%   flights (group Modules, name module_<message>, plot_module), as their fields differ per log.
%   The plotters/ folder next to this file is put on the path when it is not, so pprz_plot and pprz_view work
%   whether or not the path was set with addpath(genpath(...)).
    plotters = fullfile(fileparts(mfilename('fullpath')), 'plotters');
    if ~any(strcmp(plotters, strsplit(path, pathsep)))
        addpath(plotters);
    end
    p = @(name, group, title, needs, fn) struct('name', name, 'group', group, 'title', title, ...
        'needs', {needs}, 'fn', fn);
    list = [
        p('overview',       'Overview',            'Flight overview',               {'ROTORCRAFT_FP', 'ENERGY', 'ROTORCRAFT_STATUS'}, @plot_overview)
        p('map_height',     'Map',                 'Map coloured by height',        {'GPS_INT', 'ROTORCRAFT_FP'}, @(d, f) plot_map(f, 'altitude'))
        p('map_speed',      'Map',                 'Map coloured by ground speed',  {'GPS_INT', 'ROTORCRAFT_FP'}, @(d, f) plot_map(f, 'speed'))
        p('map_mode',       'Map',                 'Map coloured by autopilot mode', {'GPS_INT', 'ROTORCRAFT_FP'}, @(d, f) plot_map(f, 'mode'))
        p('map_battery',    'Map',                 'Map coloured by battery',       {'GPS_INT', 'ROTORCRAFT_FP'}, @(d, f) plot_map(f, 'battery'))
        p('status',         'Overview',            'Rotorcraft status',             {'ROTORCRAFT_STATUS'}, @plot_rotorcraft_status)
        p('settings',       'Overview',            'Setting changes',               {}, @plot_settings)
        p('nav_status',     'Overview',            'Navigation (block, stage, distances)', {'ROTORCRAFT_NAV_STATUS'}, @plot_nav_status)
        p('euler',          'Attitude',            'Euler angles',                  {'AHRS_REF_QUAT'}, @(d, f) plot_eul(d))
        p('stab',           'Attitude',            'Stabilisation attitude',        {'STAB_ATTITUDE'}, @(d, f) plot_stab_attitude(d))
        p('stab_indi',      'Attitude',            'Stabilisation INDI',            {'STAB_ATTITUDE_INDI'}, @(d, f) plot_stab_attitude_indi(d))
        p('indi_rotwing',   'Attitude',            'INDI rotating wing',            {'ROTATING_WING_STATE'}, @(d, f) plot_indi_rotwing(d))
        p('rates',          'Attitude',            'Body rates / acceleration',     {'BODY_RATES_ACCEL', 'IMU_GYRO', 'IMU_GYRO_SCALED'}, @(d, f) plot_body_rates_accel(d))
        p('position',       'Guidance',            'Position, angles and speed',    {'ROTORCRAFT_FP'}, @(d, f) plot_rotorcraft_fp(d))
        p('guidance',       'Guidance',            'Guidance',                      {'GUIDANCE'}, @(d, f) plot_guidance(d))
        p('guidance_indi',  'Guidance',            'Guidance INDI hybrid',          {'GUIDANCE_INDI_HYBRID'}, @(d, f) plot_guidance_indi_hybrid(d))
        p('hybrid',         'Guidance',            'Hybrid guidance',               {'HYBRID_GUIDANCE'}, @(d, f) plot_hybrid_guidance(d))
        p('hover_loop',     'Guidance',            'Hover loop',                    {'HOVER_LOOP'}, @(d, f) plot_hover_loop(d))
        p('cmd',            'Guidance',            'Rotorcraft commands',           {'ROTORCRAFT_CMD'}, @(d, f) plot_rotorcraft_cmd(d))
        p('guidance_ref',   'Guidance',            'Guidance reference and height',  {'GUIDANCE_H_REF_INT', 'INS_Z'}, @(d, f) plot_guidance_ref(d))
        p('wind',           'Guidance',            'Wind',                          {'AIR_DATA.wind', 'WIND_INFO_RET'}, @(d, f) plot_wind(d))
        p('gps',            'Navigation sensors',  'GPS',                           {'GPS_INT'}, @(d, f) plot_gps(d))
        p('gps_sats',       'Navigation sensors',  'GPS satellites',                {'SVINFO'}, @(d, f) plot_gps_sats(d))
        p('ekf2',           'Navigation sensors',  'INS EKF2 (innovations, GPS drift, status)', {'INS_EKF2'}, @(d, f) plot_ekf2(d))
        p('optitrack',      'Navigation sensors',  'External pose (OptiTrack)',     {'EXTERNAL_POSE_DOWN'}, @(d, f) plot_optitrack(d))
        p('airspeed',       'Navigation sensors',  'Airspeed and angle of attack',  {'AIR_DATA', 'AIRSPEED_RAW', 'AOA'}, @(d, f) plot_airspeed(d))
        p('baro',           'Navigation sensors',  'Barometers',                    {'AIR_DATA', 'BARO_RAW'}, @(d, f) plot_baro(d))
        p('lidar',          'Navigation sensors',  'Lidar',                         {'LIDAR'}, @(d, f) plot_lidar(d))
        p('ground',         'Navigation sensors',  'Ground detection',              {'GROUND_DETECT'}, @(d, f) plot_ground_detect(d))
        p('imu',            'IMU',                 'IMU (accelerometer, gyro, magnetometer)', {'IMU_ACCEL', 'IMU_GYRO', 'IMU_MAG', 'IMU_ACCEL_SCALED', 'IMU_GYRO_SCALED', 'IMU_MAG_SCALED'}, @plot_imu)
        p('vibration',      'IMU',                 'Vibration over time and rotor speed', {'IMU_ACCEL', 'IMU_GYRO', 'IMU_ACCEL_SCALED', 'IMU_GYRO_SCALED'}, @(d, f) plot_vibration(f))
        p('ahrs_bias',      'IMU',                 'AHRS bias estimates',           {'AHRS_BIAS'}, @plot_ahrs_bias)
        p('actuators',      'Actuators & power',   'Actuators',                     {'ACTUATORS'}, @(d, f) plot_actuators(d))
        p('commands',       'Actuators & power',   'Commands',                      {'COMMANDS'}, @(d, f) plot_commands(d))
        p('allocation',     'Actuators & power',   'Control allocation (WLS)',      {'WLS_U'}, @(d, f) plot_allocation(d))
        p('esc',            'Actuators & power',   'ESC telemetry',                 {'ESC_TELEMETRY', 'ESC'}, @(d, f) plot_esc(d))
        p('servo',          'Actuators & power',   'Servo telemetry',               {'SERVO_TELEMETRY'}, @(d, f) plot_servo(d))
        p('t4',             'Actuators & power',   'Serial actuators (T4)',         {'SERIAL_ACT_T4_IN'}, @(d, f) plot_serial_act_t4(d))
        p('energy',         'Actuators & power',   'Energy',                        {'ENERGY'}, @(d, f) plot_energy(d))
        p('battery',        'Actuators & power',   'Battery (cells, current, energy left)', {'ENERGY', 'BAT.voltage', 'ROTORCRAFT_STATUS.vsupply'}, @(d, f) plot_battery(f))
        p('battery_discharge', 'Actuators & power', 'Battery discharge curve',      {'ENERGY.current', 'ENERGY.amps', 'BAT.amps'}, @(d, f) plot_battery_discharge(f))
        p('power',          'Actuators & power',   'Power devices',                 {'POWER_DEVICE'}, @(d, f) plot_powers(d))
        p('eff_mat',        'Effectiveness',       'Effectiveness matrix (G)',      {'EFF_MAT_G'}, @(d, f) plot_eff_mat(d))
        p('eff_mat_stab',   'Effectiveness',       'Effectiveness matrix (stab)',   {'EFF_MAT_STAB'}, @(d, f) plot_eff_mat_stab(d))
        p('eff_mat_guid',   'Effectiveness',       'Effectiveness matrix (guidance)', {'EFF_MAT_GUID'}, @(d, f) plot_eff_mat_guid(d))
        p('rotwing',        'Rotating wing',       'Rotating wing state',           {'ROTATING_WING_STATE'}, @(d, f) plot_rotwing_state(d))
        p('wing_tilt',      'Tilt wing',           'Wing tilt (front and back)',    {'EFF_SCHEDULING_CARGODRONE'}, @(d, f) plot_wing_tilt(d, f))
        p('tiltwing_overview', 'Tilt wing',        'Tilt-wing overview',            {'EFF_SCHEDULING_CARGODRONE.front_deg'}, @(d, f) plot_tiltwing_overview(f))
        p('trim_map',       'Tilt wing',           'Trim at steady points against tilt', {'EFF_SCHEDULING_CARGODRONE.front_deg'}, @(d, f) plot_trim_map(f))
        p('tilt_actuator',  'Tilt wing',           'Tilt actuator performance',     {'EFF_SCHEDULING_CARGODRONE.front_sp'}, @(d, f) plot_tilt_actuator(f))
        p('flight_envelope', 'Tilt wing',          'Flight envelope (airspeed against tilt)', {'EFF_SCHEDULING_CARGODRONE.front_deg'}, @(d, f) plot_flight_envelope(f))
        p('pitch_trim',     'Tilt wing',           'Pitch trim loop (NAV)',         {'CARGODRONE_PITCH_TRIM.offset'}, @(d, f) plot_pitch_trim(f))
        p('summary',        'Analysis',            'Flight summary per phase',      {'ROTORCRAFT_FP'}, @(d, f) plot_flight_summary(f))
        p('power_curve',    'Analysis',            'Power against airspeed',        {'ENERGY.current', 'ENERGY.amps', 'BAT.amps'}, @(d, f) plot_power_curve(f))
        p('battery_health', 'Analysis',            'Battery health (resistance, sag)', {'ENERGY.current', 'ENERGY.amps', 'BAT.amps'}, @(d, f) plot_battery_health(f))
        p('saturation',     'Analysis',            'Control saturation',            {'WLS_U'}, @(d, f) plot_saturation(f))
        p('yaw_control',    'Analysis',            'Yaw control (asked and given)', {'WLS_V.v+WLS_U.u+EFF_MAT_STAB.G1_yaw'}, @(d, f) plot_yaw_control(f))
        p('tracking',       'Analysis',            'Attitude tracking per phase',   {'STAB_ATTITUDE.att_ref'}, @(d, f) plot_tracking(f))
        p('oscillation',    'Analysis',            'Roll and pitch oscillations',   {'IMU_GYRO', 'IMU_GYRO_SCALED', 'BODY_RATES_ACCEL'}, @(d, f) plot_oscillation(f))
        p('model_check',    'Analysis',            'INDI effectiveness check',      {'EFF_MAT_STAB+WLS_U+IMU_GYRO', 'EFF_MAT_STAB+WLS_U+IMU_GYRO_SCALED', 'EFF_MAT_STAB+WLS_U+BODY_RATES_ACCEL'}, @(d, f) plot_model_check(f))
        p('airspeed_check', 'Analysis',            'Airspeed sensor check',         {'AIR_DATA.airspeed', 'AIRSPEED_RAW'}, @(d, f) plot_airspeed_check(f))
        p('nav_tracking',   'Analysis',            'NAV tracking',                  {'SEGMENT', 'CIRCLE'}, @(d, f) plot_nav_tracking(f))
        p('turns',          'Analysis',            'Turn coordination',             {'ROTORCRAFT_FP'}, @(d, f) plot_turns(f))
        p('rc',             'Radio & errors',      'RC controls and switches',      {'ROTORCRAFT_RADIO_CONTROL'}, @(d, f) plot_rc_controls(d))
        p('errors',         'Radio & errors',      'Bus errors (I2C, UART)',        {'I2C_ERRORS', 'UART_ERRORS'}, @(d, f) plot_errors(d))
        p('datalink',       'Radio & errors',      'Datalink',                      {'DATALINK_REPORT'}, @(d, f) plot_datalink(d))
        p('link_stats',     'Radio & errors',      'Link statistics per node',      {'LINK_STATS'}, @(d, f) plot_link_stats(d))
        ];
    if nargin > 0
        list = [list; module_plots(flights)];
    end
end

function extra = module_plots(flights)
    % One plot per message of the module_telemetry / module_datalink classes in these flights (by message name).
    extra = struct('name', {}, 'group', {}, 'title', {}, 'needs', {}, 'fn', {});
    if ~iscell(flights)
        flights = num2cell(flights);
    end
    keys = {};
    for k = 1:numel(flights)
        fl = flights{k};
        if ~isstruct(fl) || ~isfield(fl, 'messages') || ~isstruct(fl.messages)
            continue
        end
        for name = fieldnames(fl.messages)'
            def = fl.messages.(name{1});
            if isfield(def, 'class') && any(strcmp(def.class, {'module_telemetry', 'module_datalink'}))
                keys{end + 1} = name{1}; %#ok<AGROW>
            end
        end
    end
    for key = reshape(unique(keys), 1, [])
        msg = key{1};
        label = ['Module ' msg];
        if numel(msg) > 3 && strcmp(msg(end - 2:end), '_UP')
            label = sprintf('Module %s (from the ground)', msg(1:end - 3));
        end
        extra(end + 1, 1) = struct('name', ['module_' lower(msg)], 'group', 'Modules', 'title', label, ...
            'needs', {{msg}}, 'fn', @(d, f) plot_module(d, f, msg)); %#ok<AGROW>
    end
end
