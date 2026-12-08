import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:toolkit/runtime/localsend_identity.dart';

void main() {
  test('self-signed identity works for mutual TLS and its fingerprint is the certificate hash', () async {
    final id = LocalSendIdentity.generate();
    final der = base64Decode(id.certPem.split('\n').where((l) => l.isNotEmpty && !l.startsWith('-----')).join());
    expect(id.fingerprint, sha256.convert(der).toString().toUpperCase());
    final out = Platform.environment['LS_CERT_OUT'];
    if (out != null) File(out).writeAsStringSync(id.certPem);

    // A TLS server that requires a client certificate, like LocalSend in HTTPS mode.
    final serverCtx = SecurityContext()
      ..useCertificateChainBytes(utf8.encode(id.certPem))
      ..usePrivateKeyBytes(utf8.encode(id.keyPem))
      // BoringSSL only accepts client certificates it trusts; LocalSend accepts any validly signed one.
      ..setTrustedCertificatesBytes(utf8.encode(id.certPem));
    final server = await HttpServer.bindSecure(InternetAddress.loopbackIPv4, 0, serverCtx, requestClientCertificate: true);
    String? seen;
    server.listen((req) {
      final c = req.certificate;
      seen = c == null ? null : sha256.convert(c.der).toString().toUpperCase();
      req.response
        ..write('ok')
        ..close();
    });
    final clientCtx = SecurityContext(withTrustedRoots: false)
      ..useCertificateChainBytes(utf8.encode(id.certPem))
      ..usePrivateKeyBytes(utf8.encode(id.keyPem));
    final client = HttpClient(context: clientCtx)..badCertificateCallback = (cert, host, port) => sha256.convert(cert.der).toString().toUpperCase() == id.fingerprint;
    final res = await (await client.getUrl(Uri.parse('https://127.0.0.1:${server.port}/'))).close();
    expect(await res.transform(utf8.decoder).join(), 'ok');
    expect(seen, id.fingerprint);
    client.close();
    await server.close();

  });
}
