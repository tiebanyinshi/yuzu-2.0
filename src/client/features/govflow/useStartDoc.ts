import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { errorMessage } from '../../lib/api';
import { useToast } from '../../components/Toast';

/**
 * 发起一张单据：成了就打开它；没成弹提示（failTitle 如「没有提交」），对话框与填的内容都留着。
 * refresh：清单、供应商这些已经取过的数据也要跟着变的，一起重新取。
 */
export function useStartDoc(failTitle: string, send: () => Promise<{ docId: number }>, { refresh = false } = {}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  return useMutation({
    mutationFn: send,
    onSuccess: (r) => {
      if (refresh) void qc.invalidateQueries({ queryKey: ['gf'] });
      navigate(`/oa/gov/${r.docId}`);
    },
    onError: (e) => toast({ tone: 'error', title: failTitle, body: errorMessage(e) }),
  });
}
