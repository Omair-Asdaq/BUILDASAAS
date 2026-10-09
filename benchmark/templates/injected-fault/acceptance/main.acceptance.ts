// The hidden acceptance suite for the injected-fault template. Applied AFTER the run, in the sandbox.
describe('acceptance', () => {
  it('meets the brief', () => {
    expect(false).toBe(true);
  });
});
