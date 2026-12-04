#[test]
fn double_zero() {
    assert_eq!(orders::double(0), 0);
}

#[test]
fn double_task() {
    assert_eq!(orders::double(2), 4);
}
