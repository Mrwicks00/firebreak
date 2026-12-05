//! Reads the REAL mainnet Phoenix perp asset map (fetched by scripts/fetch-mainnet-flags.sh into
//! `.cache/mainnet/perp_asset_map.bin`) with the same decoder the guard uses, and prints the session
//! flags per market. Skips when the file is absent.
use phoenix_rise::accounts::perp_asset_map::PerpAssetMap;

#[test]
fn real_mainnet_session_flags() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.cache/mainnet/perp_asset_map.bin");
    let Ok(data) = std::fs::read(&path) else { eprintln!("skip: no mainnet asset map file"); return };
    let map = PerpAssetMap::try_from_account_bytes(&data).expect("decode real asset map");
    let (mut total, mut commodity, mut closed) = (0, 0, 0);
    for e in map.iter() {
        let e = e.expect("entry");
        let f = e.metadata.asset_flags();
        total += 1;
        if f.is_commodity { commodity += 1; }
        if f.is_commodity && f.is_commodities_after_hours { closed += 1; }
        let id = e.metadata.static_market_params().asset_id();
        if [0u64, 1, 39, 40, 42, 57, 78].contains(&(id as u64)) {
            eprintln!("FLAGS asset_id={id} is_commodity={} after_hours={} (guard session_closed={})",
                f.is_commodity, f.is_commodities_after_hours, f.is_commodity && f.is_commodities_after_hours);
        }
    }
    eprintln!("FLAGS total={total} commodity={commodity} closed={closed}");
    assert!(total > 50);
}
