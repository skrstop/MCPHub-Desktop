// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import './expectMatchers';

describe('expectMatchers', () => {
  it('toBeInTheDocument passes for elements and fails for null', () => {
    const div = document.createElement('div');
    expect(div).toBeInTheDocument();
    expect(() => expect(null).toBeInTheDocument()).toThrow(/to be in the document/);
    expect(() => expect(undefined).toBeInTheDocument()).toThrow();
    // negated failure -> message with the "not" phrasing
    expect(() => expect(div).not.toBeInTheDocument()).toThrow(/not to be in the document/);
  });

  it('toBeDisabled passes only for disabled elements', () => {
    const disabled = document.createElement('button');
    disabled.disabled = true;
    const enabled = document.createElement('button');
    expect(disabled).toBeDisabled();
    expect(() => expect(enabled).toBeDisabled()).toThrow(/to be disabled/);
    expect(() => expect(null).toBeDisabled()).toThrow();
    expect(() => expect(disabled).not.toBeDisabled()).toThrow(/not to be disabled/);
  });

  it('toBeEnabled passes for elements that are not disabled', () => {
    const enabled = document.createElement('button');
    const disabled = document.createElement('button');
    disabled.disabled = true;
    expect(enabled).toBeEnabled();
    expect(() => expect(disabled).toBeEnabled()).toThrow(/to be enabled/);
    expect(() => expect(null).toBeEnabled()).toThrow();
    expect(() => expect(enabled).not.toBeEnabled()).toThrow(/not to be enabled/);
  });

  it('toBeEmptyDOMElement passes only for empty, text-less elements', () => {
    const empty = document.createElement('div');
    expect(empty).toBeEmptyDOMElement();
    const withChild = document.createElement('div');
    withChild.appendChild(document.createElement('span'));
    expect(() => expect(withChild).toBeEmptyDOMElement()).toThrow(/to be empty/);
    const withText = document.createElement('div');
    withText.textContent = 'hello';
    expect(() => expect(withText).toBeEmptyDOMElement()).toThrow();
    expect(() => expect(null).toBeEmptyDOMElement()).toThrow();
    expect(() => expect(empty).not.toBeEmptyDOMElement()).toThrow(/not to be empty/);
  });
});
