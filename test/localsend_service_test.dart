import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:toolkit/runtime/localsend_identity.dart';
import 'package:toolkit/runtime/localsend_service.dart';

/// A minimal LocalSend v2 peer in HTTPS mode, the way the LocalSend app runs:
/// it demands a client certificate and checks the claimed fingerprint against it.
class FakeLocalSend {
  final LocalSendIdentity id = LocalSendIdentity.generate(commonName: 'Fake LocalSend');
  late HttpServer server;
  final received = <String, List<int>>{};
  String? senderFingerprintSeen;
  String? certFingerprintSeen;
  String? textSeen;

  Future<void> start(String trustPem) async {
    final ctx = SecurityContext(withTrustedRoots: false)
      ..useCertificateChainBytes(utf8.encode(id.certPem))
      ..usePrivateKeyBytes(utf8.encode(id.keyPem))
      ..setTrustedCertificatesBytes(utf8.encode(trustPem));
    // BoringSSL in tests won't accept an unknown self-signed client cert without this;
    // the real LocalSend accepts any valid self-signed cert.
    server = await HttpServer.bindSecure(InternetAddress.loopbackIPv4, 0, ctx, requestClientCertificate: true);
    final tokens = <String, String>{};
    final names = <String, String>{};
    server.listen((req) async {
      final cert = req.certificate;
      final path = req.uri.path;
      Future<void> reply(int code, [Object? body]) async {
        req.response.statusCode = code;
        if (body != null) req.response.write(jsonEncode(body));
        await req.response.close();
      }

      if (cert == null) return reply(401, {'message': 'client certificate required'});
      certFingerprintSeen = sha256.convert(cert.der).toString().toUpperCase();
      if (path == '/api/localsend/v2/register') {
        await utf8.decodeStream(req);
        return reply(200, {'alias': 'Fake', 'version': '2.1', 'deviceModel': 'Test', 'deviceType': 'desktop', 'fingerprint': id.fingerprint, 'download': false});
      }
      if (path == '/api/localsend/v2/prepare-upload') {
        final j = jsonDecode(await utf8.decodeStream(req)) as Map<String, dynamic>;
        senderFingerprintSeen = (j['info'] as Map)['fingerprint'] as String;
        if (senderFingerprintSeen != certFingerprintSeen) return reply(403);
        final files = (j['files'] as Map).cast<String, dynamic>();
        if (files.length == 1 && (files.values.first as Map)['fileType'] == 'text/plain' && (files.values.first as Map)['preview'] != null) {
          textSeen = (files.values.first as Map)['preview'] as String;
          return reply(204);
        }
        files.forEach((k, v) {
          tokens[k] = 'tok$k';
          names[k] = (v as Map)['fileName'] as String;
        });
        return reply(200, {'sessionId': 's1', 'files': tokens});
      }
      if (path == '/api/localsend/v2/upload') {
        final q = req.uri.queryParameters;
        if (q['sessionId'] != 's1' || tokens[q['fileId']] != q['token']) return reply(403);
        final bytes = <int>[];
        await for (final c in req) {
          bytes.addAll(c);
        }
        received[names[q['fileId']]!] = bytes;
        return reply(200);
      }
      return reply(404);
    });
  }
}

Future<void> waitFor(bool Function() cond) async {
  for (var i = 0; i < 100 && !cond(); i++) {
    await Future<void>.delayed(const Duration(milliseconds: 50));
  }
}

void main() {
  late Directory tmp;
  late LocalSendService svc;

  setUp(() async {
    tmp = await Directory.systemTemp.createTemp('ls_test');
    final recv = Directory('${tmp.path}/recv');
    svc = LocalSendService(() async => tmp, () async => recv);
    await svc.load();
    await svc.start();
  });

  tearDown(() async {
    await svc.stop();
    await tmp.delete(recursive: true);
  });

  test('sends files and text to an HTTPS LocalSend peer with a client certificate', () async {
    final peer = FakeLocalSend();
    await peer.start((jsonDecode(File('${tmp.path}/localsend_identity.json').readAsStringSync()) as Map)['cert'] as String);
    final dev = await svc.probe('127.0.0.1', atPort: peer.server.port);
    expect(dev, isNotNull);
    expect(dev!.https, isTrue);
    expect(dev.fingerprint, peer.id.fingerprint);

    final f = File('${tmp.path}/hello.txt')..writeAsStringSync('hello localsend');
    final t = await svc.sendFiles(dev.fingerprint, [f.path], names: ['folder/hello.txt']);
    await waitFor(() => t.status != 'waiting' && t.status != 'transferring');
    expect(t.status, 'done', reason: t.error);
    expect(utf8.decode(peer.received['folder/hello.txt']!), 'hello localsend');
    expect(peer.senderFingerprintSeen, svc.fingerprint);
    expect(peer.certFingerprintSeen, svc.fingerprint);

    final m = await svc.sendFiles(dev.fingerprint, [], text: 'a message');
    await waitFor(() => m.status != 'waiting');
    expect(m.status, 'done');
    expect(peer.textSeen, 'a message');
    await peer.server.close(force: true);
  });

  test('receives files from a LocalSend sender after the user accepts', () async {
    final client = HttpClient();
    final base = 'http://127.0.0.1:${svc.boundPort}/api/localsend/v2';
    Future<(int, String)> post(String url, Object body) async {
      final req = await client.postUrl(Uri.parse(url));
      req.add(body is List<int> ? body : utf8.encode(jsonEncode(body)));
      final res = await req.close();
      return (res.statusCode, await res.transform(utf8.decoder).join());
    }

    final info = await (await (await client.getUrl(Uri.parse('$base/info'))).close()).transform(utf8.decoder).join();
    expect(jsonDecode(info)['fingerprint'], svc.fingerprint);

    final sender = {'alias': 'Phone', 'version': '2.1', 'fingerprint': 'ABC', 'port': 53317, 'protocol': 'http', 'download': false};
    final prep = post('$base/prepare-upload', {
      'info': sender,
      'files': {
        'f1': {'id': 'f1', 'fileName': 'photo.jpg', 'size': 4, 'fileType': 'image/jpeg'},
        'f2': {'id': 'f2', 'fileName': '../../evil.txt', 'size': 2, 'fileType': 'text/plain'},
      },
    });
    await waitFor(() => svc.transfers.isNotEmpty);
    final t = svc.transfers.first;
    expect(t.status, 'pending');
    svc.respond(t.id, true);
    final (code, body) = await prep;
    expect(code, 200);
    final j = jsonDecode(body) as Map<String, dynamic>;
    final sid = j['sessionId'];
    final tokens = (j['files'] as Map).cast<String, String>();

    // Wrong token is refused.
    expect((await post('$base/upload?sessionId=$sid&fileId=f1&token=nope', [1])).$1, 403);
    expect((await post('$base/upload?sessionId=$sid&fileId=f1&token=${tokens['f1']}', [1, 2, 3, 4])).$1, 200);
    expect((await post('$base/upload?sessionId=$sid&fileId=f2&token=${tokens['f2']}', [5, 6])).$1, 200);
    expect(t.status, 'done');
    expect(File('${tmp.path}/recv/photo.jpg').readAsBytesSync(), [1, 2, 3, 4]);
    // Path traversal is stripped: the file stays inside the received folder.
    expect(File('${tmp.path}/recv/evil.txt').existsSync(), isTrue);
    expect(File('${tmp.path}/evil.txt').existsSync(), isFalse);

    // Declined and PIN flows.
    final declined = post('$base/prepare-upload', {
      'info': sender,
      'files': {
        'x': {'id': 'x', 'fileName': 'x.bin', 'size': 1, 'fileType': 'application/octet-stream'},
      },
    });
    await waitFor(() => svc.transfers.first.status == 'pending' && svc.transfers.first.id != t.id);
    svc.respond(svc.transfers.first.id, false);
    expect((await declined).$1, 403);

    await svc.configure(pin: '1234');
    expect((await post('$base/prepare-upload', {'info': sender, 'files': {}})).$1, 401);
    expect((await post('$base/prepare-upload?pin=9999', {'info': sender, 'files': {}})).$1, 401);

    await svc.configure(pin: '', autoAccept: 'all');
    final (tc, _) = await post('$base/prepare-upload', {
      'info': sender,
      'files': {
        'm': {'id': 'm', 'fileName': 'msg.txt', 'size': 5, 'fileType': 'text/plain', 'preview': 'hello'},
      },
    });
    expect(tc, 204);
    expect(svc.transfers.first.text, 'hello');
    client.close(force: true);
  });
}
