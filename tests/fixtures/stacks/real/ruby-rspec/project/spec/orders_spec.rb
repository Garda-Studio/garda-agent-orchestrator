require_relative "../lib/orders"

RSpec.describe Orders do
  it "double_zero" do
    expect(Orders.double(0)).to eq(0)
  end
end
