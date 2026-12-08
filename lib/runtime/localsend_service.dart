import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:mime/mime.dart';
import 'package:path/path.dart' as p;

import 'localsend_identity.dart';
import 'notification_service.dart';

/// A device found on the local network that speaks the LocalSend protocol
/// (the LocalSend app on any platform, or AIO Tool Kit's shareAnything).
class LsDevice {
  String alias;
  String version;
  String? deviceModel;
  String? deviceType;
  final String fingerprint;
  String ip;
  int port;
  bool https;
  DateTime lastSeen;

  LsDevice({
    required this.alias,
    required this.version,
    required this.fingerprint,
    required this.ip,
    required this.port,
    required this.https,
    this.deviceModel,
    this.deviceType,
    DateTime? lastSeen,
  }) : lastSeen = lastSeen ?? DateTime.now();

  Map<String, dynamic> toJson() => {
        'id': fingerprint,
        'alias': alias,
        'version': version,
        'deviceModel': deviceModel,
        'deviceType': deviceType,
        'ip': ip,
        'port': port,
        'https': https,
        'lastSeen': lastSeen.toIso8601String(),
      };
}

class LsFile {
  final String id;
  final String name;
  final int size;
  final String mime;
  String? path; // local path (sender: source; receiver: destination)
  String? token;
  String? preview;
  int done = 0;
  String status = 'waiting'; // waiting | transferring | done | failed | skipped

  LsFile({required this.id, required this.name, required this.size, required this.mime, this.path, this.preview});

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'size': size,
        'mime': mime,
        'path': path,
        'done': done,
        'status': status,
        if (preview != null) 'preview': preview,
      };
}

/// One send or receive session.
class LsTransfer {
  final String id;
  final bool incoming;
  final String peerAlias;
  final String peerId;
  final String peerIp;
  final List<LsFile> files;
  final DateTime startedAt = DateTime.now();
  String status; // pending | waiting | transferring | done | declined | failed | cancelled
  String? error;
  String? sessionId;
  String? text; // a text message rather than files
  Completer<bool>? decision;
  bool cancelRequested = false;
  int _speedBase = 0;
  DateTime _speedAt = DateTime.now();
  double speed = 0;

  LsTransfer({required this.id, required this.incoming, required this.peerAlias, required this.peerId, required this.peerIp, required this.files, required this.status, this.text});

  int get total => files.where((f) => f.status != 'skipped').fold(0, (s, f) => s + f.size);
  int get done => files.fold(0, (s, f) => s + f.done);

  void tick() {
    final now = DateTime.now();
    final ms = now.difference(_speedAt).inMilliseconds;
    if (ms >= 700) {
      speed = (done - _speedBase) * 1000 / ms;
      _speedBase = done;
      _speedAt = now;
    }
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'incoming': incoming,
        'peer': peerAlias,
        'peerId': peerId,
        'status': status,
        'error': error,
        'text': text,
        'total': total,
        'done': done,
        'speed': speed.round(),
        'startedAt': startedAt.toIso8601String(),
        'files': files.map((f) => f.toJson()).toList(),
      };
}

class LsError implements Exception {
  final String code;
  final String message;
  const LsError(this.code, this.message);
  @override
  String toString() => message;
}

/// LocalSend v2 protocol: multicast discovery, a REST server that receives
/// files, and a client that sends them (HTTP or HTTPS with a client certificate).
class LocalSendService extends ChangeNotifier {
  static const port = 53317;
  static const multicastGroup = '224.0.0.167';
  static const protocolVersion = '2.1';
  static const _api = '/api/localsend/v2';
  static const MethodChannel _android = MethodChannel('webdeck/files');

  final Future<Directory> Function() _baseDir;
  final Future<Directory> Function() receivedDir;
  final NotificationService? _notifications;

  LocalSendService(this._baseDir, this.receivedDir, [this._notifications]);

  bool enabled = false;
  String alias = '';
  String autoAccept = 'ask'; // ask | favorites | all
  String pin = '';
  final Set<String> favorites = {};
  String? lastError;
  int boundPort = port;

  LocalSendIdentity? _identity;
  HttpServer? _server;
  final List<RawDatagramSocket> _sockets = [];
  Timer? _announceTimer;
  final Map<String, LsDevice> _devices = {};
  final List<LsTransfer> _transfers = [];
  LsTransfer? _activeIncoming;
  HttpClient? _client;

  List<LsDevice> get devices {
    final cutoff = DateTime.now().subtract(const Duration(minutes: 3));
    return _devices.values.where((d) => d.lastSeen.isAfter(cutoff)).toList()..sort((a, b) => a.alias.toLowerCase().compareTo(b.alias.toLowerCase()));
  }

  List<LsTransfer> get transfers => List.unmodifiable(_transfers);
  String get fingerprint => _identity?.fingerprint ?? '';
  bool get running => _server != null;

  static String get deviceModel => Platform.isMacOS
      ? 'macOS'
      : Platform.isWindows
          ? 'Windows'
          : Platform.isLinux
              ? 'Linux'
              : Platform.isAndroid
                  ? 'Android'
                  : Platform.isIOS
                      ? 'iPhone'
                      : 'Device';
  static String get deviceType => (Platform.isAndroid || Platform.isIOS) ? 'mobile' : 'desktop';

  Future<File> _settingsFile() async => File(p.join((await _baseDir()).path, 'localsend.json'));

  Future<void> load() async {
    try {
      final f = await _settingsFile();
      if (await f.exists()) {
        final j = jsonDecode(await f.readAsString()) as Map<String, dynamic>;
        enabled = j['enabled'] == true;
        alias = (j['alias'] as String?) ?? '';
        autoAccept = (j['autoAccept'] as String?) ?? 'ask';
        pin = (j['pin'] as String?) ?? '';
        favorites.addAll(((j['favorites'] as List?) ?? const []).cast<String>());
      }
    } catch (_) {}
    if (alias.isEmpty) alias = _defaultAlias();
    if (enabled) unawaited(start());
  }

  Future<void> _save() async {
    try {
      await (await _settingsFile()).writeAsString(jsonEncode({'enabled': enabled, 'alias': alias, 'autoAccept': autoAccept, 'pin': pin, 'favorites': favorites.toList()}));
    } catch (_) {}
  }

  static String _defaultAlias() {
    const adjectives = ['Swift', 'Bright', 'Calm', 'Clever', 'Brave', 'Lucky', 'Sunny', 'Happy', 'Quiet', 'Bold'];
    const nouns = ['Otter', 'Falcon', 'Maple', 'Comet', 'Panda', 'Tiger', 'Cedar', 'Koala', 'Robin', 'Lynx'];
    final r = Random();
    return '${adjectives[r.nextInt(adjectives.length)]} ${nouns[r.nextInt(nouns.length)]}';
  }

  Future<void> configure({String? alias, String? autoAccept, String? pin, String? favorite, bool? favoriteOn}) async {
    if (alias != null && alias.trim().isNotEmpty) this.alias = alias.trim().substring(0, min(alias.trim().length, 40));
    if (autoAccept != null && const ['ask', 'favorites', 'all'].contains(autoAccept)) this.autoAccept = autoAccept;
    if (pin != null) this.pin = pin.trim();
    if (favorite != null) favoriteOn == false ? favorites.remove(favorite) : favorites.add(favorite);
    await _save();
    if (running && alias != null) _announce();
    notifyListeners();
  }

  Future<void> setEnabled(bool on) async {
    enabled = on;
    await _save();
    on ? await start() : await stop();
  }

  Map<String, dynamic> _info({bool announce = false}) => {
        'alias': alias,
        'version': protocolVersion,
        'deviceModel': deviceModel,
        'deviceType': deviceType,
        'fingerprint': fingerprint,
        'port': boundPort,
        'protocol': 'http',
        'download': false,
        'announce': announce,
        'announcement': announce,
      };

  // ------------------------------------------------------------------ lifecycle
  Future<void> start() async {
    if (_server != null) return;
    lastError = null;
    _identity ??= await LocalSendIdentity.loadOrCreate(await _baseDir());
    final id = _identity!;
    final ctx = SecurityContext(withTrustedRoots: false)
      ..useCertificateChainBytes(utf8.encode(id.certPem))
      ..usePrivateKeyBytes(utf8.encode(id.keyPem));
    _client = HttpClient(context: ctx)
      ..connectionTimeout = const Duration(seconds: 4)
      ..idleTimeout = const Duration(seconds: 15)
      // LocalSend devices use self-signed certificates. Accept them only when the
      // certificate matches the fingerprint the device announced.
      ..badCertificateCallback = (cert, host, p) {
        final fp = sha256.convert(cert.der).toString().toUpperCase();
        return _devices.values.any((d) => d.ip == host && d.fingerprint.toUpperCase() == fp) || _pendingScanHosts.contains(host);
      };
    try {
      _server = await HttpServer.bind(InternetAddress.anyIPv4, port, shared: true);
    } catch (_) {
      try {
        _server = await HttpServer.bind(InternetAddress.anyIPv4, 0);
      } catch (e) {
        lastError = 'Could not open a port for receiving: $e';
        notifyListeners();
        return;
      }
    }
    boundPort = _server!.port;
    _server!.listen(_handle, onError: (_) {});
    await _startMulticast();
    _announce();
    _announceTimer = Timer.periodic(const Duration(seconds: 20), (_) => _announce());
    notifyListeners();
  }

  Future<void> stop() async {
    _announceTimer?.cancel();
    for (final s in _sockets) {
      s.close();
    }
    _sockets.clear();
    await _server?.close(force: true);
    _server = null;
    _client?.close(force: true);
    _client = null;
    _devices.clear();
    if (Platform.isAndroid) {
      try {
        await _android.invokeMethod('multicastLock', {'on': false});
      } catch (_) {}
    }
    notifyListeners();
  }

  // ------------------------------------------------------------------ discovery
  Future<void> _startMulticast() async {
    if (Platform.isAndroid) {
      // Android drops multicast packets unless the app holds a multicast lock.
      try {
        await _android.invokeMethod('multicastLock', {'on': true});
      } catch (_) {}
    }
    try {
      final s = await RawDatagramSocket.bind(InternetAddress.anyIPv4, port, reuseAddress: true, reusePort: Platform.isMacOS || Platform.isIOS || Platform.isLinux);
      final group = InternetAddress(multicastGroup);
      var joined = false;
      try {
        for (final iface in await NetworkInterface.list(type: InternetAddressType.IPv4)) {
          if (iface.addresses.every((a) => a.isLoopback)) continue;
          try {
            s.joinMulticast(group, iface);
            joined = true;
          } catch (_) {}
        }
      } catch (_) {}
      if (!joined) {
        try {
          s.joinMulticast(group);
        } catch (_) {}
      }
      s.multicastLoopback = false;
      s.listen((event) {
        if (event != RawSocketEvent.read) return;
        final dg = s.receive();
        if (dg != null) _onDatagram(dg);
      });
      _sockets.add(s);
    } catch (e) {
      lastError = 'Automatic discovery is unavailable on this network. Use "Scan network" or add a device by address.';
    }
  }

  void _announce() {
    final msg = utf8.encode(jsonEncode(_info(announce: true)));
    for (final s in _sockets) {
      try {
        s.send(msg, InternetAddress(multicastGroup), port);
      } catch (_) {}
    }
  }

  /// Sends our announcement again and forgets devices that went quiet.
  Future<void> refresh() async {
    _devices.removeWhere((_, d) => DateTime.now().difference(d.lastSeen) > const Duration(minutes: 3));
    _announce();
    notifyListeners();
  }

  void _onDatagram(Datagram dg) {
    Map<String, dynamic> j;
    try {
      j = jsonDecode(utf8.decode(dg.data)) as Map<String, dynamic>;
    } catch (_) {
      return;
    }
    final fp = j['fingerprint'];
    if (fp is! String || fp.isEmpty || fp == fingerprint || j['alias'] is! String) return;
    final dev = _upsert(j, dg.address.address);
    final announce = j['announce'] == true || j['announcement'] == true || (j['version'] == '2.2' && j['announce'] == null);
    if (announce) {
      // Answer over HTTP (v2), with a UDP reply as a fallback for older devices.
      unawaited(_register(dev).catchError((_) {
        for (final s in _sockets) {
          try {
            s.send(utf8.encode(jsonEncode(_info())), InternetAddress(multicastGroup), port);
          } catch (_) {}
        }
        return false;
      }));
    }
  }

  LsDevice _upsert(Map<String, dynamic> j, String ip) {
    final fp = j['fingerprint'] as String;
    final dev = _devices[fp];
    final portNum = (j['port'] as num?)?.toInt() ?? port;
    final https = (j['protocol'] as String? ?? 'https') == 'https';
    if (dev != null) {
      dev
        ..alias = j['alias'] as String? ?? dev.alias
        ..version = j['version'] as String? ?? dev.version
        ..deviceModel = j['deviceModel'] as String? ?? dev.deviceModel
        ..deviceType = j['deviceType'] as String? ?? dev.deviceType
        ..ip = ip
        ..port = portNum
        ..https = https
        ..lastSeen = DateTime.now();
    } else {
      _devices[fp] = LsDevice(
        alias: j['alias'] as String? ?? 'Unknown',
        version: j['version'] as String? ?? '2.0',
        deviceModel: j['deviceModel'] as String?,
        deviceType: j['deviceType'] as String?,
        fingerprint: fp,
        ip: ip,
        port: portNum,
        https: https,
      );
    }
    notifyListeners();
    return _devices[fp]!;
  }

  Uri _uri(String ip, int port, bool https, String route, [Map<String, String>? q]) =>
      Uri(scheme: https ? 'https' : 'http', host: ip, port: port, path: '$_api/$route', queryParameters: q == null || q.isEmpty ? null : q);

  Future<bool> _register(LsDevice d) async {
    final res = await _post(_uri(d.ip, d.port, d.https, 'register'), jsonEncode(_info()), timeout: const Duration(seconds: 4));
    return res.$1 == 200;
  }

  final Set<String> _pendingScanHosts = {};

  /// Asks every address on this device's subnets whether it runs LocalSend.
  /// Used when multicast is blocked (some routers, iOS without the multicast entitlement).
  Future<int> scan() async {
    final before = _devices.length;
    final hosts = <String>[];
    try {
      for (final iface in await NetworkInterface.list(type: InternetAddressType.IPv4)) {
        for (final a in iface.addresses) {
          if (a.isLoopback || a.address.startsWith('169.254.')) continue;
          final parts = a.address.split('.');
          for (var i = 1; i < 255; i++) {
            final h = '${parts[0]}.${parts[1]}.${parts[2]}.$i';
            if (h != a.address) hosts.add(h);
          }
        }
      }
    } catch (_) {}
    var next = 0;
    Future<void> worker() async {
      while (next < hosts.length) {
        final h = hosts[next++];
        await probe(h);
      }
    }

    await Future.wait(List.generate(40, (_) => worker()));
    notifyListeners();
    return _devices.length - before;
  }

  /// Checks one address (both HTTPS and HTTP); adds and returns the device if found.
  Future<LsDevice?> probe(String host, {int? atPort}) async {
    final pt = atPort ?? port;
    for (final https in [true, false]) {
      _pendingScanHosts.add(host);
      try {
        final res = await _post(_uri(host, pt, https, 'register'), jsonEncode(_info()), timeout: const Duration(milliseconds: 1200));
        if (res.$1 == 200) {
          final j = jsonDecode(res.$2) as Map<String, dynamic>;
          if ((j['fingerprint'] as String?)?.isNotEmpty == true && j['fingerprint'] != fingerprint) {
            return _upsert({...j, 'port': pt, 'protocol': https ? 'https' : 'http'}, host);
          }
        }
      } catch (_) {
        // Not this protocol / nothing there.
      } finally {
        _pendingScanHosts.remove(host);
      }
    }
    return null;
  }

  Future<(int, String)> _post(Uri uri, String body, {Duration timeout = const Duration(seconds: 10)}) async {
    final client = _client;
    if (client == null) throw const LsError('off', 'shareAnything is turned off');
    final req = await client.postUrl(uri).timeout(timeout);
    req.headers.contentType = ContentType.json;
    req.add(utf8.encode(body));
    final res = await req.close().timeout(timeout);
    final text = await res.transform(utf8.decoder).join().timeout(timeout);
    return (res.statusCode, text);
  }

  // ------------------------------------------------------------------ server
  Future<void> _json(HttpRequest req, int status, [Object? body]) async {
    req.response.statusCode = status;
    if (body != null) {
      req.response.headers.contentType = ContentType.json;
      req.response.write(jsonEncode(body));
    }
    await req.response.close();
  }

  Future<void> _handle(HttpRequest req) async {
    final path = req.uri.path;
    final ip = req.connectionInfo?.remoteAddress.address ?? '';
    try {
      if (req.method == 'GET' && (path == '$_api/info' || path == '/api/localsend/v1/info')) {
        return await _json(req, 200, _info()..remove('announce')..remove('announcement'));
      }
      if (req.method == 'POST' && path == '$_api/register') {
        final j = jsonDecode(await utf8.decodeStream(req)) as Map<String, dynamic>;
        if (j['fingerprint'] is String && j['fingerprint'] != fingerprint) _upsert(j, ip);
        return await _json(req, 200, {'alias': alias, 'version': protocolVersion, 'deviceModel': deviceModel, 'deviceType': deviceType, 'fingerprint': fingerprint, 'download': false});
      }
      if (req.method == 'POST' && path == '$_api/prepare-upload') return await _prepareUpload(req, ip);
      if (req.method == 'POST' && path == '$_api/upload') return await _upload(req, ip);
      if (req.method == 'POST' && path == '$_api/cancel') {
        final t = _activeIncoming;
        if (t != null && t.sessionId == req.uri.queryParameters['sessionId']) {
          t.status = 'cancelled';
          _activeIncoming = null;
          notifyListeners();
        }
        return await _json(req, 200);
      }
      return await _json(req, 404, {'message': 'Not found'});
    } catch (e) {
      try {
        await _json(req, 500, {'message': '$e'});
      } catch (_) {}
    }
  }

  Future<void> _prepareUpload(HttpRequest req, String ip) async {
    if (pin.isNotEmpty) {
      final given = req.uri.queryParameters['pin'];
      if (given == null) return _json(req, 401, {'message': 'PIN required'});
      if (given != pin) return _json(req, 401, {'message': 'Invalid PIN'});
    }
    if (_activeIncoming != null && const ['pending', 'transferring'].contains(_activeIncoming!.status)) {
      return _json(req, 409, {'message': 'Blocked by another session'});
    }
    final j = jsonDecode(await utf8.decodeStream(req)) as Map<String, dynamic>;
    final info = (j['info'] as Map?)?.cast<String, dynamic>() ?? const {};
    final filesJ = (j['files'] as Map?)?.cast<String, dynamic>() ?? const {};
    if (filesJ.isEmpty) return _json(req, 400, {'message': 'No files provided'});
    final senderFp = info['fingerprint'] as String? ?? '';
    if (senderFp.isNotEmpty && senderFp != fingerprint) _upsert(info, ip);

    final files = <LsFile>[];
    filesJ.forEach((k, v) {
      final f = (v as Map).cast<String, dynamic>();
      files.add(LsFile(
        id: (f['id'] ?? k).toString(),
        name: (f['fileName'] as String?) ?? 'file',
        size: (f['size'] as num?)?.toInt() ?? 0,
        mime: (f['fileType'] as String?) ?? 'application/octet-stream',
        preview: f['preview'] as String?,
      ));
    });
    // A message is sent as a single text file whose content is in "preview".
    final isText = files.length == 1 && files.first.mime.startsWith('text') && files.first.preview != null && files.first.preview!.length >= files.first.size;
    final t = LsTransfer(
      id: _newId(),
      incoming: true,
      peerAlias: info['alias'] as String? ?? ip,
      peerId: senderFp,
      peerIp: ip,
      files: files,
      status: 'pending',
      text: isText ? files.first.preview : null,
    );
    _addTransfer(t);
    _activeIncoming = t;

    final auto = autoAccept == 'all' || (autoAccept == 'favorites' && favorites.contains(senderFp));
    bool accepted;
    if (auto) {
      accepted = true;
    } else {
      t.decision = Completer<bool>();
      notifyListeners();
      unawaited(_notifications?.post(
            appId: 'nearby-share',
            appName: 'shareAnything',
            title: isText ? '${t.peerAlias} sent you a message' : '${t.peerAlias} wants to send ${files.length} file${files.length == 1 ? '' : 's'}',
            body: isText ? (t.text!.length > 120 ? '${t.text!.substring(0, 120)}…' : t.text!) : 'Open shareAnything to accept.',
          ) ??
          Future.value());
      accepted = await t.decision!.future.timeout(const Duration(seconds: 90), onTimeout: () => false);
    }
    if (!accepted) {
      t.status = t.status == 'cancelled' ? 'cancelled' : 'declined';
      _activeIncoming = null;
      notifyListeners();
      return _json(req, 403, {'message': 'Rejected'});
    }
    if (isText) {
      t.status = 'done';
      files.first.status = 'done';
      files.first.done = files.first.size;
      _activeIncoming = null;
      notifyListeners();
      return _json(req, 204);
    }
    t.sessionId = _newId();
    t.status = 'transferring';
    final tokens = <String, String>{};
    for (final f in files) {
      f.token = _newId();
      tokens[f.id] = f.token!;
    }
    notifyListeners();
    return _json(req, 200, {'sessionId': t.sessionId, 'files': tokens});
  }

  Future<void> _upload(HttpRequest req, String ip) async {
    final q = req.uri.queryParameters;
    final t = _activeIncoming;
    if (t == null || t.sessionId != q['sessionId']) return _json(req, 403, {'message': 'Invalid session'});
    final matches = t.files.where((f) => f.id == q['fileId'] && f.token == q['token']);
    if (matches.isEmpty) return _json(req, 403, {'message': 'Invalid token'});
    final f = matches.first;
    final dir = await receivedDir();
    final target = await _uniqueTarget(dir, f.name);
    await target.parent.create(recursive: true);
    f.path = target.path;
    f.status = 'transferring';
    final sink = target.openWrite();
    try {
      await for (final chunk in req) {
        if (t.status == 'cancelled') throw const LsError('cancelled', 'Cancelled by sender');
        sink.add(chunk);
        f.done += chunk.length;
        t.tick();
        _throttledNotify();
      }
      await sink.close();
      f.status = 'done';
      _scan(target.path);
    } catch (e) {
      await sink.close();
      try {
        await target.delete();
      } catch (_) {}
      f.status = 'failed';
      t.error = '$e';
    }
    if (t.files.every((x) => x.status == 'done' || x.status == 'failed' || x.status == 'skipped')) {
      t.status = t.files.any((x) => x.status == 'failed') ? 'failed' : 'done';
      _activeIncoming = null;
      if (t.status == 'done') {
        unawaited(_notifications?.post(
              appId: 'nearby-share',
              appName: 'shareAnything',
              title: 'Received ${t.files.length == 1 ? t.files.first.name : '${t.files.length} files'}',
              body: 'From ${t.peerAlias}. Saved to Downloads/Toolkit/Received.',
            ) ??
            Future.value());
      }
    }
    notifyListeners();
    return _json(req, f.status == 'done' ? 200 : 500);
  }

  Future<File> _uniqueTarget(Directory dir, String rawName) async {
    // Folders are sent as "folder/sub/file.txt": keep the structure, but never outside dir.
    final segments = rawName.replaceAll('\\', '/').split('/').map((s) => s.replaceAll(RegExp(r'[\x00-\x1f:*?"<>|]'), '_').trim()).where((s) => s.isNotEmpty && s != '.' && s != '..').toList();
    if (segments.isEmpty) segments.add('file');
    var file = File(p.joinAll([dir.path, ...segments]));
    final stem = p.basenameWithoutExtension(file.path), ext = p.extension(file.path), parent = file.parent.path;
    for (var i = 2; await file.exists(); i++) {
      file = File(p.join(parent, '$stem ($i)$ext'));
    }
    return file;
  }

  void _scan(String path) {
    if (!Platform.isAndroid) return;
    unawaited(_android.invokeMethod('scan', {
      'paths': [path],
    }).catchError((_) => null));
  }

  Timer? _notifyTimer;
  void _throttledNotify() {
    if (_notifyTimer?.isActive == true) return;
    _notifyTimer = Timer(const Duration(milliseconds: 300), notifyListeners);
  }

  void respond(String transferId, bool accept) {
    final t = _transfers.where((x) => x.id == transferId).firstOrNull;
    if (t == null || t.decision == null || t.decision!.isCompleted) return;
    t.decision!.complete(accept);
  }

  // ------------------------------------------------------------------ client
  Future<LsTransfer> sendFiles(String deviceId, List<String> paths, {String? text, String? pin, List<String>? names}) async {
    final d = _devices[deviceId];
    if (d == null) throw const LsError('not_found', 'That device is no longer on the network');
    final files = <LsFile>[];
    if (text != null) {
      final bytes = utf8.encode(text);
      files.add(LsFile(id: _newId(), name: '${_newId()}.txt', size: bytes.length, mime: 'text/plain', preview: text));
    }
    for (var i = 0; i < paths.length; i++) {
      final f = File(paths[i]);
      if (!await f.exists()) throw LsError('not_found', 'File not found: ${p.basename(paths[i])}');
      final name = names != null && i < names.length ? names[i] : p.basename(paths[i]);
      files.add(LsFile(id: _newId(), name: name, size: await f.length(), mime: lookupMimeType(name) ?? 'application/octet-stream', path: f.path));
    }
    if (files.isEmpty) throw const LsError('bad_request', 'Nothing to send');
    final t = LsTransfer(id: _newId(), incoming: false, peerAlias: d.alias, peerId: d.fingerprint, peerIp: d.ip, files: files, status: 'waiting', text: text);
    _addTransfer(t);
    unawaited(_runSend(t, d, pin));
    return t;
  }

  Future<void> _runSend(LsTransfer t, LsDevice d, String? pin) async {
    try {
      final body = jsonEncode({
        'info': _info()..remove('announce')..remove('announcement'),
        'files': {
          for (final f in t.files)
            f.id: {
              'id': f.id,
              'fileName': f.name,
              'size': f.size,
              'fileType': f.mime,
              if (f.preview != null) 'preview': f.preview,
            },
        },
      });
      final res = await _post(_uri(d.ip, d.port, d.https, 'prepare-upload', {if (pin != null && pin.isNotEmpty) 'pin': pin}), body, timeout: const Duration(seconds: 100));
      switch (res.$1) {
        case 200:
          break;
        case 204:
          t.status = 'done';
          for (final f in t.files) {
            f.done = f.size;
            f.status = 'done';
          }
          notifyListeners();
          return;
        case 401:
          throw LsError('pin', pin == null || pin.isEmpty ? '${d.alias} needs a PIN' : 'Wrong PIN');
        case 403:
          t.status = 'declined';
          t.error = '${d.alias} declined';
          notifyListeners();
          return;
        case 409:
          throw LsError('busy', '${d.alias} is busy with another transfer');
        case 429:
          throw const LsError('busy', 'Too many attempts. Wait a moment.');
        default:
          throw LsError('failed', 'The other device answered ${res.$1}');
      }
      final j = jsonDecode(res.$2) as Map<String, dynamic>;
      t.sessionId = j['sessionId'] as String?;
      final tokens = ((j['files'] as Map?) ?? const {}).cast<String, dynamic>();
      t.status = 'transferring';
      notifyListeners();
      for (final f in t.files) {
        if (t.cancelRequested) break;
        final token = tokens[f.id];
        if (token == null) {
          f.status = 'skipped';
          continue;
        }
        if (f.path == null) {
          f.status = 'done';
          continue;
        }
        f.status = 'transferring';
        final req = await _client!.postUrl(_uri(d.ip, d.port, d.https, 'upload', {'sessionId': t.sessionId!, 'fileId': f.id, 'token': token.toString()}));
        req.contentLength = f.size;
        req.headers.contentType = ContentType.parse(f.mime);
        await for (final chunk in File(f.path!).openRead()) {
          if (t.cancelRequested) break;
          req.add(chunk);
          f.done += chunk.length;
          t.tick();
          _throttledNotify();
          await req.flush();
        }
        if (t.cancelRequested) {
          req.abort();
          break;
        }
        final r = await req.close();
        await r.drain<void>();
        f.status = r.statusCode == 200 ? 'done' : 'failed';
        if (r.statusCode != 200) throw LsError('failed', 'Upload of ${f.name} failed (${r.statusCode})');
      }
      if (t.cancelRequested) {
        t.status = 'cancelled';
        if (t.sessionId != null) {
          unawaited(_post(_uri(d.ip, d.port, d.https, 'cancel', {'sessionId': t.sessionId!}), '').catchError((_) => (0, '')));
        }
      } else {
        t.status = 'done';
      }
    } on LsError catch (e) {
      t.status = 'failed';
      t.error = e.message;
      if (e.code == 'pin') t.error = 'PIN: ${e.message}';
    } catch (e) {
      t.status = t.cancelRequested ? 'cancelled' : 'failed';
      t.error = t.cancelRequested ? null : 'Could not reach ${d.alias}: ${e is TimeoutException ? 'timed out' : e}';
    }
    notifyListeners();
  }

  void cancel(String transferId) {
    final t = _transfers.where((x) => x.id == transferId).firstOrNull;
    if (t == null) return;
    t.cancelRequested = true;
    if (t.incoming) {
      if (t.decision != null && !t.decision!.isCompleted) {
        t.status = 'cancelled';
        t.decision!.complete(false);
      } else if (t.status == 'transferring') {
        t.status = 'cancelled';
        _activeIncoming = null;
      }
    }
    notifyListeners();
  }

  void clearFinished() {
    _transfers.removeWhere((t) => !const ['pending', 'waiting', 'transferring'].contains(t.status));
    notifyListeners();
  }

  void _addTransfer(LsTransfer t) {
    _transfers.insert(0, t);
    if (_transfers.length > 100) _transfers.removeRange(100, _transfers.length);
    notifyListeners();
  }

  static final _rnd = Random.secure();
  static String _newId() => List.generate(16, (_) => _rnd.nextInt(256).toRadixString(16).padLeft(2, '0')).join();

  Map<String, dynamic> status() => {
        'enabled': enabled,
        'running': running,
        'alias': alias,
        'fingerprint': fingerprint,
        'port': boundPort,
        'autoAccept': autoAccept,
        'pin': pin.isNotEmpty,
        'favorites': favorites.toList(),
        'deviceModel': deviceModel,
        'error': lastError,
      };
}
