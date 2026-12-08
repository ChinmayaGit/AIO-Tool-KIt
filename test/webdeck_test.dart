import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:archive/archive.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:toolkit/data/models/installed_app.dart';
import 'package:toolkit/data/repositories/app_repository.dart';
import 'package:toolkit/data/services/archive_extractor_service.dart';
import 'package:toolkit/data/services/demo_apps_factory.dart';
import 'package:toolkit/data/services/local_server_service.dart';
import 'package:toolkit/data/services/storage_service.dart';

void main() {
  group('Multi-Framework Support & SPA Routing Tests', () {
    late Directory tempDir;
    late StorageService storage;
    late ArchiveExtractorService extractor;
    late LocalServerService server;
    late AppRepository repository;

    setUp(() async {
      tempDir = await Directory.systemTemp.createTemp('webdeck_framework_test_');
      storage = StorageService(customBaseDir: tempDir);
      extractor = ArchiveExtractorService();
      server = LocalServerService();
      repository = AppRepository(
        storageService: storage,
        extractorService: extractor,
        serverService: server,
      );
    });

    tearDown(() async {
      await server.stopAll();
      if (await tempDir.exists()) {
        await tempDir.delete(recursive: true);
      }
    });

    test('Installs demo web bundle, verifies manifest, and serves via loopback HTTP', () async {
      final zipBytes = DemoAppsFactory.createArcadeDemoZip();

      final app = await repository.installFromBytes(
        appId: 'test_neon_game',
        name: 'Test Neon Game',
        version: '1.0.0',
        description: 'Test Description',
        zipBytes: zipBytes,
      );

      expect(app.id, 'test_neon_game');
      expect(app.name, 'Neon Arcade 2048');
      expect(app.entryHtml, 'index.html');
      expect(app.framework, 'HTML5 App');

      // Spin up embedded loopback server
      final instance = await repository.launchApp(app);
      expect(instance.port, greaterThan(1024));
      expect(repository.isAppRunning(app.id), isTrue);

      final response = await http.get(Uri.parse(instance.launchUrl));
      expect(response.statusCode, 200);
      expect(response.body, contains('Neon Arcade'));
      expect(response.headers['access-control-allow-origin'], '*');

      await repository.stopApp(app.id);
    });

    test('Supports React/Vue/Angular SPA Client-Side Routing (History API Fallback)', () async {
      // Create a mock React app inside a dist/ folder
      final archive = Archive();
      const reactIndex = '<!DOCTYPE html><html><body><div id="root">React App</div></body></html>';
      const reactJs = 'console.log("react bundle");';

      archive.addFile(ArchiveFile('dist/index.html', reactIndex.length, utf8.encode(reactIndex)));
      archive.addFile(ArchiveFile('dist/assets/index-react.js', reactJs.length, utf8.encode(reactJs)));

      final zipBytes = Uint8List.fromList(ZipEncoder().encode(archive));

      final app = await repository.installFromBytes(
        appId: 'my_react_spa',
        name: 'React SPA',
        version: '2.0.0',
        description: 'Vite React App',
        zipBytes: zipBytes,
      );

      expect(app.framework, 'React / Vite');
      expect(app.webRootRelative, 'dist');

      final instance = await repository.launchApp(app);

      // 1. Direct root access
      final rootRes = await http.get(Uri.parse(instance.launchUrl));
      expect(rootRes.statusCode, 200);
      expect(rootRes.body, contains('React App'));

      // 2. Direct asset access
      final assetRes = await http.get(Uri.parse('${instance.launchUrl}assets/index-react.js'));
      expect(assetRes.statusCode, 200);
      expect(assetRes.body, contains('react bundle'));

      // 3. SPA Route (e.g. /dashboard/analytics): Should return index.html with 200 OK
      final spaRouteRes = await http.get(Uri.parse('${instance.launchUrl}dashboard/analytics'));
      expect(spaRouteRes.statusCode, 200);
      expect(spaRouteRes.body, contains('React App'));

      await repository.stopApp(app.id);
    });

    test('Supports Flutter Web builds (build/web/ with WASM/JS)', () async {
      final archive = Archive();
      const flutterIndex = '<!DOCTYPE html><html><head><base href="/"></head><body>Flutter Web</body></html>';
      const flutterJs = 'window._flutter = {};';

      archive.addFile(ArchiveFile('build/web/index.html', flutterIndex.length, utf8.encode(flutterIndex)));
      archive.addFile(ArchiveFile('build/web/flutter.js', flutterJs.length, utf8.encode(flutterJs)));

      final zipBytes = Uint8List.fromList(ZipEncoder().encode(archive));

      final app = await repository.installFromBytes(
        appId: 'flutter_web_app',
        name: 'Flutter App',
        version: '1.0.0',
        description: 'Compiled Flutter Web Build',
        zipBytes: zipBytes,
      );

      expect(app.framework, 'Flutter Web');
      expect(app.webRootRelative, 'build/web');

      final instance = await repository.launchApp(app);
      final res = await http.get(Uri.parse(instance.launchUrl));
      expect(res.statusCode, 200);
      expect(res.body, contains('Flutter Web'));

      await repository.stopApp(app.id);
    });

    test('Correctly serves nested subfolder archives (like GitHub main.zip) without 404', () async {
      final appDir = Directory('${tempDir.path}/nested_repo_app');
      final nestedFolder = Directory('${appDir.path}/MyRepo-main/public');
      await nestedFolder.create(recursive: true);

      final indexFile = File('${nestedFolder.path}/index.html');
      await indexFile.writeAsString('<!DOCTYPE html><html><body><h1>Nested Web App Works</h1></body></html>');

      // Create an app record simulating previously installed nested repo
      final app = InstalledApp(
        id: 'nested_repo_app',
        name: 'Nested Repo App',
        description: 'Repo with nested main folder',
        version: 'main',
        repoUrl: 'https://github.com/test/repo',
        installedPath: appDir.path,
        entryHtml: 'MyRepo-main/public/index.html',
        installedAt: DateTime.now(),
        sizeBytes: 1024,
      );

      final instance = await repository.launchApp(app);
      expect(instance.launchUrl, startsWith('http://127.0.0.1:'));

      // Root request must return 200 OK with the nested index.html content (NOT 404 Not Found)
      final res = await http.get(Uri.parse(instance.launchUrl));
      expect(res.statusCode, 200);
      expect(res.body, contains('Nested Web App Works'));

      await repository.stopApp(app.id);
    });

    test('Consistent port assignment guarantees persistent LocalStorage and IndexedDB origins', () async {
      final port1 = server.getConsistentPortForApp('my_react_spa');
      final port2 = server.getConsistentPortForApp('my_react_spa');
      expect(port1, port2);
      expect(port1, greaterThanOrEqualTo(15000));
    });

    test('BackupService exports all apps and restores them completely', () async {
      final zipBytes = DemoAppsFactory.createArcadeDemoZip();
      await repository.installFromBytes(
        appId: 'backup_test_app',
        name: 'Backup Test App',
        version: '1.0.0',
        description: 'Test Description',
        zipBytes: zipBytes,
      );

      final backupDir = Directory('${tempDir.path}/backups');
      await backupDir.create();

      // Export
      final backupFile = await repository.createBackup(backupDir);
      expect(await backupFile.exists(), isTrue);
      expect(await backupFile.length(), greaterThan(0));

      // Restore to a fresh storage
      final restoreTempDir = Directory('${tempDir.path}/restore_target');
      await restoreTempDir.create();
      final restoreStorage = StorageService(customBaseDir: restoreTempDir);
      final restoreRepo = AppRepository(storageService: restoreStorage);

      final restoredCount = await restoreRepo.restoreBackup(backupFile);
      expect(restoredCount, greaterThan(0));

      final restoredApps = await restoreRepo.getInstalledApps();
      expect(restoredApps.isNotEmpty, isTrue);
    });

    test('Ignores Vite node_modules server.js and prefers dist over public docs', () async {
      final appDir = Directory('${tempDir.path}/mario_like_bundle');
      await appDir.create(recursive: true);

      final distIndex = File('${appDir.path}/web/dist/index.html');
      await distIndex.parent.create(recursive: true);
      await distIndex.writeAsString('<html><body>Mario game</body></html>');

      final docsIndex = File('${appDir.path}/rea/website/public/index.html');
      await docsIndex.parent.create(recursive: true);
      await docsIndex.writeAsString(
        '<html><body>Docs mention http://127.0.0.1:3000 and sqlite</body></html>',
      );

      final viteServer = File(
        '${appDir.path}/web/node_modules/vite/dist/node/chunks/server.js',
      );
      await viteServer.parent.create(recursive: true);
      await viteServer.writeAsString('export { createServer };');

      final bundleInfo = await extractor.inspectDirectory(appDir);

      expect(bundleInfo.webRootRelative, 'web/dist');
      expect(bundleInfo.entryHtmlRelative, 'web/dist/index.html');
      expect(bundleInfo.backendRequirement, isNull);
    });

    test('Detects .NET API, SQL Server hints, Vite UI, and API health URL like EMPManagement', () async {
      final appDir = Directory('${tempDir.path}/emp_management');
      await appDir.create(recursive: true);

      final csproj = File('${appDir.path}/EmployeeApi/EmployeeApi.csproj');
      await csproj.parent.create(recursive: true);
      await csproj.writeAsString('''
<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.Data.SqlClient" Version="5.2.0" />
  </ItemGroup>
</Project>
''');

      final launch = File('${appDir.path}/EmployeeApi/Properties/launchSettings.json');
      await launch.parent.create(recursive: true);
      await launch.writeAsString('''
{
  "profiles": {
    "http": {
      "commandName": "Project",
      "applicationUrl": "http://localhost:5018",
      "environmentVariables": { "ASPNETCORE_ENVIRONMENT": "Development" }
    }
  }
}
''');

      final appsettings = File('${appDir.path}/EmployeeApi/appsettings.json');
      await appsettings.writeAsString('''
{
  "ConnectionStrings": {
    "Default": "Server=localhost,1433;Database=EmpDb;TrustServerCertificate=True;"
  }
}
''');

      final uiIndex = File('${appDir.path}/employee-ui/index.html');
      await uiIndex.parent.create(recursive: true);
      await uiIndex.writeAsString('''
<!doctype html>
<html><body>
  <div id="root"></div>
  <script type="module" src="/src/main.tsx"></script>
</body></html>
''');

      final viteConfig = File('${appDir.path}/employee-ui/vite.config.ts');
      await viteConfig.writeAsString("import { defineConfig } from 'vite'\nexport default defineConfig({})\n");

      final appTsx = File('${appDir.path}/employee-ui/src/App.tsx');
      await appTsx.parent.create(recursive: true);
      await appTsx.writeAsString('''
export default function App() {
  fetch("http://localhost:5018/api/employees");
  return null;
}
''');

      final falseNode = File(
        '${appDir.path}/employee-ui/node_modules/vite/dist/node/chunks/server.js',
      );
      await falseNode.parent.create(recursive: true);
      await falseNode.writeAsString('export {}');

      final bundleInfo = await extractor.inspectDirectory(appDir);
      expect(bundleInfo.backendRequirement, isNotNull);
      final req = bundleInfo.backendRequirement!;
      expect(req.requiresDotnet, isTrue);
      expect(req.dotnetProject, 'EmployeeApi/EmployeeApi.csproj');
      expect(req.backendPort, 5018);
      expect(req.apiCheckUrl, 'http://127.0.0.1:5018/api/employees');
      expect(req.requiresViteDev, isTrue);
      expect(req.viteProjectDir, 'employee-ui');
      expect(req.viteDevPort, 5173);
      expect(req.usesSqlServer, isTrue);
      expect(req.requiresNode, isFalse);
      expect(req.setupInstructions, contains('dotnet run'));
      expect(req.setupInstructions, contains('npm run dev'));
    });

  });
}
