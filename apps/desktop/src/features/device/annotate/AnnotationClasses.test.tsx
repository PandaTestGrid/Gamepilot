import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { AnnotationClasses } from './AnnotationClasses';

function Fixture({
  classes = ['骑马'],
  initial = '骑马',
  fallbackLabel = '',
}: {
  classes?: string[];
  initial?: string;
  fallbackLabel?: string;
}) {
  const [current, setCurrent] = useState(initial);
  return (
    <AnnotationClasses
      current={current}
      classes={classes}
      fallbackLabel={fallbackLabel}
      onChange={setCurrent}
    />
  );
}
function addClass(name: string, enter = false): void {
  fireEvent.click(screen.getByRole('button', { name: '添加类别' }));
  const input = screen.getByRole('textbox', { name: '新类别' });
  fireEvent.change(input, { target: { value: name } });
  if (enter) fireEvent.keyDown(input, { key: 'Enter' });
  else fireEvent.click(screen.getByRole('button', { name: '确认添加类别' }));
}

describe('图层式类别分组', () => {
  it('类别列表常驻显示，行去重并可选择', () => {
    render(<Fixture classes={['骑马', '敌人', '骑马']} />);
    expect(screen.getByText('类别')).toBeVisible();
    expect(screen.getByRole('listbox')).toBeVisible();
    expect(screen.getAllByRole('option', { name: '骑马' })).toHaveLength(1);
    expect(screen.getByRole('option', { name: '骑马' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '新类别' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: '敌人' }));
    expect(screen.getByRole('option', { name: '敌人' })).toHaveAttribute('aria-selected', 'true');
  });
  it('加号显示行内输入，添加后选中新类并隐藏输入，支持Enter', () => {
    render(<Fixture />);
    addClass('  宝箱  ');
    expect(screen.getByRole('option', { name: '宝箱' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('textbox', { name: '新类别' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: '骑马' }));
    expect(screen.getByRole('option', { name: '骑马' })).toHaveAttribute('aria-selected', 'true');
    addClass('道具', true);
    expect(screen.getByRole('option', { name: '道具' })).toHaveAttribute('aria-selected', 'true');
  });

  it('新增类别可删除并同名恢复，不残留重复候选', () => {
    render(<Fixture />);
    addClass('宝箱');
    fireEvent.click(screen.getByRole('button', { name: '删除类别 宝箱' }));
    expect(screen.queryByRole('option', { name: '宝箱' })).not.toBeInTheDocument();
    addClass('宝箱');
    expect(screen.getByRole('option', { name: '宝箱' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('option', { name: '宝箱' })).toHaveLength(1);
  });

  it('删除props类别不会因重复传入复活，仍允许重新添加', () => {
    const { rerender } = render(<Fixture classes={['骑马', '敌人', '骑马']} />);
    fireEvent.click(screen.getByRole('button', { name: '删除类别 骑马' }));
    expect(screen.queryByRole('option', { name: '骑马' })).not.toBeInTheDocument();
    rerender(<Fixture classes={['骑马', '敌人', '骑马', '宝箱']} />);
    expect(screen.queryByRole('option', { name: '骑马' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: '敌人' })).toBeInTheDocument();
    addClass('骑马');
    expect(screen.getByRole('option', { name: '骑马' })).toHaveAttribute('aria-selected', 'true');
  });

  it('只剩一个类别时也能删除，删掉当前类别会选中剩下的类别', () => {
    render(<Fixture classes={['样本', '按钮']} initial="样本" />);
    fireEvent.click(screen.getByRole('button', { name: '删除类别 样本' }));
    expect(screen.getByRole('option', { name: '按钮' })).toHaveAttribute('aria-selected', 'true');
    // 最后一个类别同样可以删掉（类别是数据的投影，不是必须先留一个占位）
    fireEvent.click(screen.getByRole('button', { name: '删除类别 按钮' }));
    expect(screen.queryByRole('option', { name: '按钮' })).not.toBeInTheDocument();
  });

  it('删掉的类别又有了框时重新显示，框不会挂在看不见的类别下', () => {
    function ContentFixture() {
      const [current, setCurrent] = useState('样本');
      const [boxes, setBoxes] = useState<string[]>([]);
      return (
        <>
          <AnnotationClasses
            current={current}
            classes={['样本', '按钮', ...boxes]}
            onChange={setCurrent}
            categoryHasContent={(name) => boxes.includes(name)}
          />
          <button type="button" onClick={() => setBoxes(['样本'])}>
            画框
          </button>
        </>
      );
    }
    render(<ContentFixture />);
    fireEvent.click(screen.getByRole('button', { name: '删除类别 样本' }));
    expect(screen.queryByRole('option', { name: '样本' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '画框' }));
    expect(screen.getByRole('option', { name: '样本' })).toBeInTheDocument();
  });

  it('重命名后旧名字不会因为仍在 props 里而残留成第二个类别，新名字可删除', () => {
    function PinnedFixture() {
      const [current, setCurrent] = useState('样本');
      // 识别器名「样本」始终在 classes 里（和真实面板一样）
      return (
        <AnnotationClasses
          current={current}
          classes={['样本', '按钮']}
          onChange={setCurrent}
          onRenameCategory={() => undefined}
        />
      );
    }
    render(<PinnedFixture />);
    fireEvent.click(screen.getByRole('button', { name: '重命名类别 样本' }));
    fireEvent.change(screen.getByRole('textbox', { name: '新名称 样本' }), { target: { value: '宝箱' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: '新名称 样本' }), { key: 'Enter' });
    expect(screen.queryByRole('option', { name: '样本' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: '宝箱' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: '删除类别 宝箱' }));
    expect(screen.queryByRole('option', { name: '宝箱' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: '按钮' })).toHaveAttribute('aria-selected', 'true');
  });

  it('当前类别没有框时不会凭空多出一个空文件夹', () => {
    render(
      <AnnotationClasses
        current="样本"
        classes={['对话']}
        onChange={() => undefined}
        categoryHasContent={() => false}
      />,
    );
    expect(screen.queryByRole('option', { name: '样本' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: '对话' })).toBeInTheDocument();
  });

  it('当前类别确实有框时仍然显示（即使不在 classes 里）', () => {
    render(
      <AnnotationClasses
        current="宝箱"
        classes={['对话']}
        onChange={() => undefined}
        categoryHasContent={(name) => name === '宝箱'}
      />,
    );
    expect(screen.getByRole('option', { name: '宝箱' })).toBeInTheDocument();
  });

  it('添加表单空白不可提交，Esc取消行内输入', () => {
    render(<Fixture />);
    fireEvent.click(screen.getByRole('button', { name: '添加类别' }));
    const input = screen.getByRole('textbox', { name: '新类别' });
    fireEvent.change(input, { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: '确认添加类别' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: '新类别' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });

  it('空current高亮实际回退类别，不添加空白选项', () => {
    render(<Fixture classes={['骑马', '敌人']} initial="" fallbackLabel="敌人" />);
    expect(screen.getByRole('option', { name: '敌人' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });

  it('类别前有眼睛开关：显示样本数，切到停用后变斜眼，点击回调类别名', () => {
    const toggled: string[] = [];
    function EyeFixture() {
      const [enabled, setEnabled] = useState(true);
      return (
        <AnnotationClasses
          current="骑马"
          classes={['骑马']}
          onChange={() => undefined}
          categoryCount={() => 2}
          categoryEnabled={() => enabled}
          onToggleCategory={(name) => {
            toggled.push(name);
            setEnabled((value) => !value);
          }}
        />
      );
    }
    render(<EyeFixture />);
    const eye = screen.getByRole('button', { name: '停用类别 骑马' });
    expect(eye).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('option', { name: /骑马/ })).toHaveTextContent('2');
    fireEvent.click(eye);
    expect(toggled).toEqual(['骑马']);
    expect(screen.getByRole('button', { name: '启用类别 骑马' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('重命名整个类别：提交后行名更新，Esc 不改名', () => {
    const renamed: [string, string][] = [];
    function RenameFixture() {
      const [current, setCurrent] = useState('骑马');
      const [classes, setClasses] = useState(['骑马', '敌人']);
      return (
        <AnnotationClasses
          current={current}
          classes={classes}
          onChange={setCurrent}
          onRenameCategory={(from, to) => {
            renamed.push([from, to]);
            setClasses((values) => values.map((name) => (name === from ? to : name)));
            if (current === from) setCurrent(to);
          }}
        />
      );
    }
    render(<RenameFixture />);
    fireEvent.click(screen.getByRole('button', { name: '重命名类别 敌人' }));
    const input = screen.getByRole('textbox', { name: '新名称 敌人' });
    fireEvent.change(input, { target: { value: '首领' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.getByRole('option', { name: '敌人' })).toBeInTheDocument();
    expect(renamed).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '重命名类别 敌人' }));
    fireEvent.change(screen.getByRole('textbox', { name: '新名称 敌人' }), { target: { value: '首领' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: '新名称 敌人' }), { key: 'Enter' });
    expect(renamed).toEqual([['敌人', '首领']]);
    expect(screen.getByRole('option', { name: '首领' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: '敌人' })).not.toBeInTheDocument();
  });
});
