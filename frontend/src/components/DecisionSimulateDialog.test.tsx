// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import DecisionSimulateDialog from './DecisionSimulateDialog';

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

const decideMock = vi.fn();
vi.mock('@/services/decisionService', () => ({
  decideDecision: (...args: unknown[]) => decideMock(...args),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && 'defaultValue' in opts ? (opts.defaultValue as string) : key,
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  decideMock.mockResolvedValue({
    decisionType: 'choice',
    scores: [1.2, -0.3],
    probabilities: [0.81, 0.19],
    index: 0,
    option: '选项A',
  });
});

const fill = () => {
  const textareas = screen.getAllByRole('textbox');
  // 顺序：state、question 两个 textarea，其后为候选项 input 列表
  fireEvent.change(textareas[0], { target: { value: '上下文' } });
  fireEvent.change(textareas[1], { target: { value: '问题' } });
  const optionInputs = textareas.slice(2);
  fireEvent.change(optionInputs[0], { target: { value: '选项A' } });
  fireEvent.change(optionInputs[1], { target: { value: '选项B' } });
};

describe('DecisionSimulateDialog', () => {
  it('渲染全部表单字段与运行按钮', () => {
    render(<DecisionSimulateDialog onClose={() => {}} enabled={true} />);
    expect(screen.getByText('pages.decision.simulateTitle')).toBeTruthy();
    expect(screen.getByText('pages.decision.fieldType')).toBeTruthy();
    expect(screen.getByText('pages.decision.fieldState')).toBeTruthy();
    expect(screen.getByText('pages.decision.fieldQuestion')).toBeTruthy();
    expect(screen.getByText('pages.decision.fieldOptions')).toBeTruthy();
    expect(screen.getByText('pages.decision.simulateRun')).toBeTruthy();
  });

  it('表单未填完时运行按钮禁用', () => {
    render(<DecisionSimulateDialog onClose={() => {}} enabled={true} />);
    const run = screen.getByText('pages.decision.simulateRun').closest('button')!;
    expect(run.disabled).toBe(true);
    fill();
    expect(run.disabled).toBe(false);
  });

  it('选项少于两个时禁用运行', () => {
    render(<DecisionSimulateDialog onClose={() => {}} enabled={true} />);
    const textareas = screen.getAllByRole('textbox');
    fireEvent.change(textareas[0], { target: { value: '上下文' } });
    fireEvent.change(textareas[1], { target: { value: '问题' } });
    fireEvent.change(textareas[2], { target: { value: '只有一个' } });
    const run = screen.getByText('pages.decision.simulateRun').closest('button')!;
    expect(run.disabled).toBe(true);
  });

  it('候选项支持增加与删除', () => {
    render(<DecisionSimulateDialog onClose={() => {}} enabled={true} />);
    // 初始两个选项，删除按钮在最少两个时禁用
    const removeBtns = screen.getAllByLabelText('pages.decision.removeOption');
    expect(removeBtns.length).toBe(2);
    expect(removeBtns[0].hasAttribute('disabled')).toBe(true);
    // 添加一个选项输入框
    fireEvent.click(screen.getByText('pages.decision.addOption'));
    expect(screen.getAllByLabelText('pages.decision.removeOption').length).toBe(3);
    // 删除后回到两个
    fireEvent.click(screen.getAllByLabelText('pages.decision.removeOption')[2]);
    expect(screen.getAllByLabelText('pages.decision.removeOption').length).toBe(2);
  });

  it('点击运行调用 decideDecision 并展示结果（选中项与概率）', async () => {
    const onClose = vi.fn();
    const onRan = vi.fn();
    render(<DecisionSimulateDialog onClose={onClose} enabled={true} onRan={onRan} />);
    fill();
    fireEvent.click(screen.getByText('pages.decision.simulateRun'));
    await waitFor(() => expect(screen.getByText('pages.decision.resultTitle')).toBeTruthy());
    // 调用成功后通知父页面刷新历史列表
    expect(onRan).toHaveBeenCalledTimes(1);
    expect(decideMock).toHaveBeenCalledWith({
      decisionType: 'choice',
      state: '上下文',
      question: '问题',
      options: ['选项A', '选项B'],
    });
    // 选中项与概率（选项A 出现在结果与列表两处）
    expect(screen.getAllByText('选项A').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('81.0%')).toBeTruthy();
    // 各选项分数
    expect(screen.getByText('1.2000')).toBeTruthy();
    expect(screen.getByText('-0.3000')).toBeTruthy();
  });

  it('调用失败展示错误信息', async () => {
    decideMock.mockRejectedValue(new Error('boom'));
    render(<DecisionSimulateDialog onClose={() => {}} enabled={true} />);
    fill();
    fireEvent.click(screen.getByText('pages.decision.simulateRun'));
    await waitFor(() => expect(screen.getByText('boom')).toBeTruthy());
  });

  it('切换决策类型', () => {
    render(<DecisionSimulateDialog onClose={() => {}} enabled={true} />);
    const combobox = screen.getByRole('combobox');
    expect(combobox.textContent).toContain('pages.decision.type_choice');
    fireEvent.click(combobox);
    fireEvent.click(screen.getByRole('option', { name: 'pages.decision.type_score' }));
    expect(combobox.textContent).toContain('pages.decision.type_score');
    expect(screen.getByText('pages.decision.type_score')).toBeTruthy();
  });

  it('预填 initial 数据（候选项不足时回退为两个空项）', () => {
    render(
      <DecisionSimulateDialog
        onClose={() => {}}
        enabled={true}
        initial={{ decisionType: 'score', state: 's', question: 'q', options: ['A'] }}
      />,
    );
    const inputs = screen.getAllByRole('textbox') as HTMLInputElement[];
    // state/question prefilled + two empty option inputs (fewer than 2 options)
    expect((inputs[0] as unknown as HTMLTextAreaElement).value).toBe('s');
    expect(inputs[2].value).toBe('');
    expect(inputs[3].value).toBe('');
    expect(screen.getByRole('combobox').textContent).toContain('pages.decision.type_score');
  });

  it('非 Escape 按键不关闭弹框', () => {
    const onClose = vi.fn();
    render(<DecisionSimulateDialog onClose={onClose} enabled={true} />);
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('响应为空时展示占位结果', async () => {
    decideMock.mockResolvedValue(null);
    render(<DecisionSimulateDialog onClose={() => {}} enabled={true} />);
    fill();
    fireEvent.click(screen.getByText('pages.decision.simulateRun'));
    await waitFor(() => expect(screen.getByText('pages.decision.resultTitle')).toBeTruthy());
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1);
  });

  it('非 Error 异常展示默认失败文案', async () => {
    decideMock.mockRejectedValue('boom-string');
    render(<DecisionSimulateDialog onClose={() => {}} enabled={true} />);
    fill();
    fireEvent.click(screen.getByText('pages.decision.simulateRun'));
    await waitFor(() => expect(screen.getByText('pages.decision.simulateFailed')).toBeTruthy());
  });

  it('预填候选项不少于两个时直接使用', () => {
    render(
      <DecisionSimulateDialog
        onClose={() => {}}
        enabled={true}
        initial={{ options: ['A', 'B', 'C'] }}
      />,
    );
    const inputs = screen.getAllByRole('textbox') as HTMLInputElement[];
    expect(inputs[2].value).toBe('A');
    expect(inputs[3].value).toBe('B');
    expect(inputs[4].value).toBe('C');
  });

  it('结果缺少 option/index 时回退到候选项列表与占位符', async () => {
    decideMock.mockResolvedValue({ decisionType: 'choice', probabilities: [0.5], index: 1 });
    render(<DecisionSimulateDialog onClose={() => {}} enabled={true} />);
    fill();
    fireEvent.click(screen.getByText('pages.decision.simulateRun'));
    await waitFor(() => expect(screen.getByText('pages.decision.resultTitle')).toBeTruthy());
    // selected falls back to ranOptions[index] -> '选项B'; score column shows '—'
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1);
    // out-of-range probability falls back to 0 -> '0.0%'
    expect(screen.getAllByText(/0\.0%/).length).toBeGreaterThanOrEqual(1);
  });

  it('决策支持未开启时显示提示', () => {
    render(<DecisionSimulateDialog onClose={() => {}} enabled={false} />);
    expect(screen.getByText('pages.decision.simulateDisabledHint')).toBeTruthy();
  });

  it('Escape 关闭弹框', () => {
    const onClose = vi.fn();
    render(<DecisionSimulateDialog onClose={onClose} enabled={true} />);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('点击关闭按钮关闭弹框', () => {
    const onClose = vi.fn();
    render(<DecisionSimulateDialog onClose={onClose} enabled={true} />);
    fireEvent.click(screen.getByLabelText('common.close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
