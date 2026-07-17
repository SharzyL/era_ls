{ lib
, stdenv
, nodejs
, pnpmConfigHook
, fetchPnpmDeps
, pnpm
, makeWrapper
}:

stdenv.mkDerivation (finalAttrs: {
  pname = "era_ls";
  version = "0.1.0";

  src = with lib.fileset; toSource {
    root = ./.;
    fileset = difference ./. (unions [
      ./flake.nix
      ./flake.lock
      ./pkg.nix
      (maybeMissing ./dist)
      (maybeMissing ./result)
      (maybeMissing ./node_modules)
      (maybeMissing ./.direnv)
    ]);
  };

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    fetcherVersion = 4;
    hash = "sha256-heaBu/zgi3Xxbgb3C26vVMuRIPylEvOJkBE2wMUUejU=";
  };

  nativeBuildInputs = [
    nodejs
    pnpm
    pnpmConfigHook
    makeWrapper
  ];

  buildPhase = ''
    runHook preBuild
    pnpm build
    runHook postBuild
  '';

  # Ship the built bundle plus a production-only node_modules, and a wrapper
  # that runs the CLI (which also launches the LSP via `era-ls lsp`).
  installPhase = ''
    runHook preInstall

    mkdir -p $out/lib/era_ls
    cp -r dist package.json $out/lib/era_ls/

    # Drop devDependencies (tsup, biome, vitest, ...) from node_modules.
    pnpm prune --prod --ignore-scripts
    cp -r node_modules $out/lib/era_ls/node_modules

    makeWrapper ${nodejs}/bin/node $out/bin/era-ls \
      --add-flags "$out/lib/era_ls/dist/cli.js"

    runHook postInstall
  '';

  meta = {
    description = "Language server and static checker for ERB (Emuera)";
    mainProgram = "era-ls";
    platforms = lib.platforms.all;
  };
})
