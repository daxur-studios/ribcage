//! Same two-node drop and whole-frame translation as test/planet-mesh.test.ts.
#[path = "support/parts.rs"]
mod parts;
use beam_core::command::*;
use beam_core::sim::{state_hash, step};
use beam_core::world::World;
use parts::cmd;

#[test]
fn local_terrain_survives_a_rebase_and_save_on_every_worker_count() {
    let r = 6_371_000.0;
    for threads in [1, 2, 8] {
        let mut w = World::new();
        w.threads = threads;
        let mut results = vec![];
        let mut setup = vec![
            cmd(CMD_SET_PLANET, 0, 0, &[0., -r, 0., r, 9.81, 0.]),
            cmd(CMD_SET_PLANET_GROUND, 0, 0, &[0.8]),
            cmd(CMD_PLANET_MESH, 2, 1, &[0., r, 0., 3., 4., 2.]),
            cmd(CMD_MESH_VERTICES, 0, 0, &[-20., 2., -20., 20., 2., -20.]),
            cmd(CMD_MESH_VERTICES, 0, 0, &[20., 2., 20., -20., 2., 20.]),
            cmd(CMD_MESH_INDICES, 0, 0, &[0., 1., 2., 0., 3., 2.]),
        ];
        for i in 0..2 {
            setup.push(cmd(CMD_ADD_NODE, 0, 0, &[(5 * i) as _, 2.6, 0., 1., 0.1]));
            setup.push(cmd(CMD_ADD_SEGMENT, u32::MAX, 0, &[]));
            setup.push(cmd(CMD_SET_NODE_SEGMENT, i, i, &[]));
        }
        assert_eq!(apply_commands(&mut w, &setup, &mut results), 0);
        for _ in 0..55 {
            step(&mut w);
        }
        assert!((w.pos[0].y - 2.1).abs() < 0.001);
        let saved = w.save();
        let mut shift = [
            cmd(CMD_REBASE, 1, 0, &[20480., 0., 0.]),
            cmd(CMD_REBASE_NODE, 99, 0, &[]),
        ];
        assert_eq!(apply_commands(&mut w, &shift, &mut results), 2);
        assert_eq!(w.save(), saved);
        shift[1].a = 0;
        assert_eq!(apply_commands(&mut w, &shift, &mut results), 0);
        assert!((w.pos[1].x - 20485.).abs() < 1e-6);
        let mut copy = World::load(&w.save()).unwrap();
        for _ in 0..30 {
            step(&mut w);
            step(&mut copy);
            assert_eq!(state_hash(&w), state_hash(&copy));
        }
        // The same reference as test/planet-mesh.test.ts in WebAssembly.
        assert_eq!(state_hash(&w), 0x5e638977e2c3d3a9, "{threads} threads");
    }
}
