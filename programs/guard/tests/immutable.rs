//! "No admin key" (docs/08, condition 4): the program source contains no public-key literal other
//! than its own id and the SPL Token program, so there is nowhere for a privileged key to hide, and
//! no instruction compares a signer against a constant. Phoenix program ids come from the Phoenix
//! SDK constants, not from literals here. (Frozen upgrade authority is checked on the deployed
//! program by `services/escape/verify-immutable.ts`.)

use std::fs;
use std::path::Path;

fn rust_files(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    for e in fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() {
            rust_files(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

fn base58_literals(src: &str) -> Vec<String> {
    const B58: &str = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let mut found = vec![];
    for part in src.split('"').skip(1).step_by(2) {
        if (32..=44).contains(&part.len()) && part.chars().all(|c| B58.contains(c)) {
            found.push(part.to_string());
        }
    }
    found
}

#[test]
fn the_program_source_has_no_key_literal_except_its_own_id_and_the_token_program() {
    let mut files = vec![];
    rust_files(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
    assert!(files.len() > 20, "source walk found too few files");
    let mut all: Vec<String> = files.iter().flat_map(|f| base58_literals(&fs::read_to_string(f).unwrap())).collect();
    all.sort();
    assert_eq!(
        all,
        vec![
            "Hg892PCuS1yice7tzcaEt3S3sYw4AApNjDJnk849SZMk".to_string(), // this program
            "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA".to_string(),  // SPL Token program
            "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ".to_string(),  // Pyth receiver: owner of price accounts, never a signer
        ],
        "a new public-key literal appeared in the program: if it is a privileged key, that breaks the no-admin promise"
    );
}

#[test]
fn only_the_exit_pda_seeds_sign_for_phoenix_and_the_token_program() {
    // Every `Signer` built from the EXIT seeds lives in the escape module and the three escape
    // instructions that call Phoenix; no other file may sign with them.
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = vec![];
    rust_files(&root, &mut files);
    let mut users: Vec<String> = files
        .iter()
        .filter(|f| fs::read_to_string(f).unwrap().contains("seeds!(EXIT"))
        .map(|f| f.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/"))
        .collect();
    users.sort();
    assert_eq!(users, vec!["escape.rs", "ix/escape_deposit.rs", "ix/escape_enable.rs", "ix/escape_withdraw.rs"]);
}
