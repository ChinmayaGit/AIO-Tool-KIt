import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:crypto/crypto.dart' as crypto;
import 'package:path/path.dart' as p;
import 'package:pointycastle/export.dart';

/// The TLS identity shareAnything uses to talk to LocalSend devices.
///
/// LocalSend (HTTPS mode) only accepts clients that present a valid
/// certificate, and checks that the fingerprint a device claims is the
/// SHA-256 of that certificate. This creates a self-signed ECDSA P-256
/// certificate once and keeps it, so the fingerprint stays stable.
class LocalSendIdentity {
  final String certPem;
  final String keyPem;

  /// Upper-case hex SHA-256 of the certificate (DER), as LocalSend computes it.
  final String fingerprint;

  const LocalSendIdentity({required this.certPem, required this.keyPem, required this.fingerprint});

  static Future<LocalSendIdentity> loadOrCreate(Directory baseDir) async {
    final file = File(p.join(baseDir.path, 'localsend_identity.json'));
    try {
      if (await file.exists()) {
        final j = jsonDecode(await file.readAsString()) as Map<String, dynamic>;
        return LocalSendIdentity(certPem: j['cert'] as String, keyPem: j['key'] as String, fingerprint: j['fingerprint'] as String);
      }
    } catch (_) {
      // Unreadable: make a new identity below.
    }
    final id = generate();
    await file.writeAsString(jsonEncode({'cert': id.certPem, 'key': id.keyPem, 'fingerprint': id.fingerprint}), flush: true);
    return id;
  }

  static LocalSendIdentity generate({String commonName = 'AIO Tool Kit'}) {
    final rnd = Random.secure();
    final seed = Uint8List.fromList(List.generate(32, (_) => rnd.nextInt(256)));
    final secure = FortunaRandom()..seed(KeyParameter(seed));
    final domain = ECDomainParameters('prime256v1');
    final gen = ECKeyGenerator()..init(ParametersWithRandom(ECKeyGeneratorParameters(domain), secure));
    final pair = gen.generateKeyPair();
    final priv = pair.privateKey;
    final pub = pair.publicKey;
    final pubBytes = pub.Q!.getEncoded(false); // 04 || X || Y

    const ecPublicKey = '1.2.840.10045.2.1', prime256v1 = '1.2.840.10045.3.1.7', ecdsaSha256 = '1.2.840.10045.4.3.2';
    final name = _Der.seq([
      _Der.set([
        _Der.seq([_Der.oid('2.5.4.3'), _Der.utf8(commonName)]),
      ]),
    ]);
    final serial = BigInt.parse(List.generate(16, (_) => rnd.nextInt(256).toRadixString(16).padLeft(2, '0')).join(), radix: 16) >> 1;
    final now = DateTime.now().toUtc().subtract(const Duration(days: 1));
    final spki = _Der.seq([
      _Der.seq([_Der.oid(ecPublicKey), _Der.oid(prime256v1)]),
      _Der.bitString(pubBytes),
    ]);
    final algId = _Der.seq([_Der.oid(ecdsaSha256)]);
    final tbs = _Der.seq([
      _Der.explicit(0, _Der.integer(BigInt.from(2))), // v3
      _Der.integer(serial),
      algId,
      name,
      _Der.seq([_Der.utcTime(now), _Der.generalizedTime(DateTime.utc(2099, 12, 31, 23, 59, 59))]),
      name,
      spki,
    ]);

    final signer = Signer('SHA-256/ECDSA')..init(true, ParametersWithRandom(PrivateKeyParameter<ECPrivateKey>(priv), secure));
    final sig = signer.generateSignature(tbs) as ECSignature;
    final sigDer = _Der.seq([_Der.integer(sig.r), _Der.integer(sig.s)]);
    final cert = _Der.seq([tbs, algId, _Der.bitString(sigDer)]);

    // PKCS#8 wrapping of the SEC1 EC private key.
    final d = _fixed(priv.d!, 32);
    final sec1 = _Der.seq([
      _Der.integer(BigInt.one),
      _Der.octets(d),
      _Der.explicit(1, _Der.bitString(pubBytes)),
    ]);
    final pkcs8 = _Der.seq([
      _Der.integer(BigInt.zero),
      _Der.seq([_Der.oid(ecPublicKey), _Der.oid(prime256v1)]),
      _Der.octets(sec1),
    ]);

    return LocalSendIdentity(
      certPem: _pem('CERTIFICATE', cert),
      keyPem: _pem('PRIVATE KEY', pkcs8),
      fingerprint: crypto.sha256.convert(cert).toString().toUpperCase(),
    );
  }

  static Uint8List _fixed(BigInt v, int len) {
    final hex = v.toRadixString(16).padLeft(len * 2, '0');
    return Uint8List.fromList(List.generate(len, (i) => int.parse(hex.substring(hex.length - len * 2 + i * 2, hex.length - len * 2 + i * 2 + 2), radix: 16)));
  }

  static String _pem(String label, List<int> der) {
    final b64 = base64Encode(der);
    final lines = [for (var i = 0; i < b64.length; i += 64) b64.substring(i, min(i + 64, b64.length))];
    return '-----BEGIN $label-----\n${lines.join('\n')}\n-----END $label-----\n';
  }
}

/// Minimal DER encoder for the few ASN.1 types a certificate needs.
class _Der {
  static Uint8List tlv(int tag, List<int> value) {
    final len = value.length;
    final List<int> l;
    if (len < 0x80) {
      l = [len];
    } else {
      final bytes = <int>[];
      for (var n = len; n > 0; n >>= 8) {
        bytes.insert(0, n & 0xff);
      }
      l = [0x80 | bytes.length, ...bytes];
    }
    return Uint8List.fromList([tag, ...l, ...value]);
  }

  static Uint8List seq(List<List<int>> items) => tlv(0x30, items.expand((e) => e).toList());
  static Uint8List set(List<List<int>> items) => tlv(0x31, items.expand((e) => e).toList());
  static Uint8List explicit(int n, List<int> inner) => tlv(0xA0 + n, inner);
  static Uint8List octets(List<int> b) => tlv(0x04, b);
  static Uint8List bitString(List<int> b) => tlv(0x03, [0, ...b]);
  static Uint8List utf8(String s) => tlv(0x0C, const Utf8Encoder().convert(s));

  static Uint8List integer(BigInt v) {
    var hex = v.toRadixString(16);
    if (hex.length.isOdd) hex = '0$hex';
    final bytes = [for (var i = 0; i < hex.length; i += 2) int.parse(hex.substring(i, i + 2), radix: 16)];
    if (bytes.isEmpty) bytes.add(0);
    if (bytes.first & 0x80 != 0) bytes.insert(0, 0); // keep it positive
    return tlv(0x02, bytes);
  }

  static Uint8List oid(String dotted) {
    final parts = dotted.split('.').map(int.parse).toList();
    final out = <int>[parts[0] * 40 + parts[1]];
    for (final v in parts.skip(2)) {
      final chunk = <int>[v & 0x7f];
      for (var n = v >> 7; n > 0; n >>= 7) {
        chunk.insert(0, 0x80 | (n & 0x7f));
      }
      out.addAll(chunk);
    }
    return tlv(0x06, out);
  }

  static String _two(int n) => n.toString().padLeft(2, '0');
  static Uint8List utcTime(DateTime t) =>
      tlv(0x17, ascii.encode('${_two(t.year % 100)}${_two(t.month)}${_two(t.day)}${_two(t.hour)}${_two(t.minute)}${_two(t.second)}Z'));
  static Uint8List generalizedTime(DateTime t) =>
      tlv(0x18, ascii.encode('${t.year}${_two(t.month)}${_two(t.day)}${_two(t.hour)}${_two(t.minute)}${_two(t.second)}Z'));
}
