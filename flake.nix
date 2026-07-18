{
  inputs = {
    nixpkgs.url = "nixpkgs";
    flake-parts.url = "flake-parts";
    treefmt-nix = {
      url = "github:numtide/treefmt-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs = { flake-parts, ... }@inputs:
    let
      name = "era_ls";

      shellOverride = pkgs: oldAttrs: {
        # In the dev shell, keep the standard JS toolchain on PATH, plus the
        # tree-sitter CLI + a C compiler for the tree-sitter-era grammar.
        nativeBuildInputs = (oldAttrs.nativeBuildInputs or [ ]) ++ [
          pkgs.biome
          pkgs.tree-sitter
          pkgs.gcc
        ];
      };
      overlay = final: _: {
        ${name} = final.callPackage ./pkg.nix { };
        "tree-sitter-era" = final.callPackage ./grammar.nix { };
      };

    in
    # flake-parts boilerplate
    flake-parts.lib.mkFlake { inherit inputs; } {
      imports = [
        inputs.treefmt-nix.flakeModule
      ];

      flake.overlays.default = overlay;

      systems = inputs.nixpkgs.lib.systems.flakeExposed;

      perSystem = { system, config, pkgs, ... }: {
        packages.default = config.legacyPackages.${name};
        packages.${name} = config.packages.default;
        packages."tree-sitter-era" = config.legacyPackages."tree-sitter-era";
        legacyPackages = pkgs;

        _module.args.pkgs = import inputs.nixpkgs {
          inherit system;
          overlays = [ overlay ];
        };

        devShells.default = config.packages.default.overrideAttrs (shellOverride pkgs);

        treefmt = {
          programs.nixpkgs-fmt.enable = true;
        };
      };
    };
}
